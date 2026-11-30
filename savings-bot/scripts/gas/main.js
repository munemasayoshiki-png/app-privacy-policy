/* global SpreadsheetApp, UrlFetchApp, PropertiesService, LockService, CacheService, ScriptApp, Utilities, __LIB, __NODES, __SETUP */
// Google Apps Script 版のランタイム（n8n を使わず、スプレッドシートだけで動かす版）
// n8n 版と同じ scripts/nodes の処理を、同じ順序で呼び出す。
// HTTP は UrlFetchApp、シートは SpreadsheetApp、AI は Gemini（既定）または OpenAI。
// API キーはスクリプト プロパティにだけ保存し、シートやコードには書かない。

var L = __LIB;
var MAX_RUN_MS = 4.5 * 60 * 1000; // Apps Script の 1 回 6 分制限に余裕を持たせる
var HANDLERS = ['runCollect', 'runAnalyze', 'runApproval'];

// ---------------- メニュー ----------------
function onOpen() {
  SpreadsheetApp.getUi().createMenu('節約ボット')
    .addItem('① 初期設定（シート・設定の不足分を追加）', 'menuSetup')
    .addItem('② Gemini APIキーを設定', 'menuSetGeminiKey')
    .addSeparator()
    .addItem('今すぐ情報収集', 'runCollect')
    .addItem('今すぐAI分析', 'runAnalyze')
    .addItem('今すぐ承認管理', 'runApproval')
    .addSeparator()
    .addItem('自動実行を開始', 'menuStartAutomation')
    .addItem('自動実行を停止', 'menuStopAutomation')
    .addItem('状態を確認', 'menuStatus')
    .addItem('診断（うまく動かないとき）', 'menuDiagnose')
    .addItem('エラーの行を再評価する', 'menuRetryErrors')
    .addItem('おすすめ設定を適用（無料枠向け）', 'menuApplyFreeTierSettings')
    .addSeparator()
    .addItem('（任意）OpenAI APIキーを設定', 'menuSetOpenAiKey')
    .addToUi();
}

function menuSetup() {
  var r = setupSheets();
  SpreadsheetApp.getUi().alert('初期設定が完了しました。\n' + r.join('\n') + '\n\n次に「② Gemini APIキーを設定」を実行してください。');
}

function promptKey_(prop, title, help) {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt(title, help, ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var key = String(res.getResponseText() || '').trim();
  if (!key) { ui.alert('キーが空です。'); return; }
  PropertiesService.getScriptProperties().setProperty(prop, key);
  ui.alert('保存しました（末尾 ' + key.slice(-4) + '）。キーはこのスクリプトのプロパティにだけ保存され、シートには書かれません。');
}
function menuSetGeminiKey() { promptKey_('GEMINI_API_KEY', 'Gemini APIキー', 'Google AI Studio（https://aistudio.google.com/apikey）で作成したキーを貼り付けてください。'); }
function menuSetOpenAiKey() { promptKey_('OPENAI_API_KEY', 'OpenAI APIキー', 'settings シートの ai_provider を openai にした場合だけ使います。'); }

function menuStartAutomation() {
  removeTriggers_();
  ScriptApp.newTrigger('runCollect').timeBased().everyHours(2).create();
  ScriptApp.newTrigger('runAnalyze').timeBased().everyHours(1).create();
  ScriptApp.newTrigger('runApproval').timeBased().atHour(7).nearMinute(10).everyDays(1).inTimezone('Asia/Tokyo').create();
  SpreadsheetApp.getUi().alert('自動実行を開始しました。\n・情報収集: 2時間ごと\n・AI分析: 1時間ごと\n・承認管理: 毎日7時ごろ\n\nX への投稿は自動では行いません。');
}
function menuStopAutomation() { var n = removeTriggers_(); SpreadsheetApp.getUi().alert('自動実行を停止しました（' + n + '件のトリガーを削除）。'); }
function removeTriggers_() {
  var n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (HANDLERS.indexOf(t.getHandlerFunction()) >= 0) { ScriptApp.deleteTrigger(t); n++; }
  });
  return n;
}

function menuStatus() {
  var props = PropertiesService.getScriptProperties();
  var settings = L.loadSettings(L.fromRows(readSheet_('settings'))).settings;
  var today = L.jstDate(new Date());
  var cost = L.fromRows(readSheet_('cost_log'));
  var allowance = L.budgetAllowance(cost, L.jstMonth(new Date()), settings, today, settings.ai_provider);
  var triggers = ScriptApp.getProjectTriggers().filter(function (t) { return HANDLERS.indexOf(t.getHandlerFunction()) >= 0; })
    .map(function (t) { return t.getHandlerFunction(); });
  var items = L.fromRows(readSheet_('items'));
  var counts = {};
  items.forEach(function (r) { counts[r.status] = (counts[r.status] || 0) + 1; });
  SpreadsheetApp.getUi().alert([
    'AI: ' + settings.ai_provider + '（' + (settings.ai_provider === 'gemini' ? settings.gemini_model : settings.openai_model) + '）',
    'Gemini APIキー: ' + (props.getProperty('GEMINI_API_KEY') ? '設定済み' : '未設定'),
    'OpenAI APIキー: ' + (props.getProperty('OPENAI_API_KEY') ? '設定済み' : '未設定'),
    '自動実行: ' + (triggers.length ? triggers.join(', ') : '停止中'),
    '今日のAI評価: ' + allowance.calls_today + '件 / 上限 ' + settings.ai_daily_max_items + '件',
    '今月のAI費用: 約' + allowance.spent + '円 / 予算 ' + settings.monthly_budget_jpy + '円',
    '件数: ' + Object.keys(counts).map(function (k) { return k + ' ' + counts[k]; }).join('、'),
  ].join('\n'));
}

// ---------------- 実行（トリガー / メニューから呼ばれる） ----------------
function runCollect() { return guard_('A_collect', collect_); }
function runAnalyze() { return guard_('B_analyze', analyze_); }
function runApproval() { return guard_('C_approval', approval_); }

function guard_(name, fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) { console.log(name + ': 別の処理が実行中のためスキップ'); return null; }
  try {
    return fn(new Date());
  } catch (e) {
    // Workflow E 相当：停止したことを errors シートに記録し、例外を再送出（Google から失敗通知メールが届く）
    try {
      appendRows_('errors', [L.toRow('errors', { timestamp: L.toJstIso(new Date()), workflow: name, stage: 'script',
        source_id: '', item_id: '', message: '処理停止: ' + String(e && e.message || e).slice(0, 500), detail: String(e && e.stack || '').slice(0, 800) })]);
    } catch (e2) { console.error(e2); }
    throw e;
  } finally {
    lock.releaseLock();
  }
}

function ctx_(out, input, now) { return { input: input, node: function (n) { return out[n] || []; }, now: now }; }
function pick_(rows, type) { return rows.filter(function (x) { return x && x._type === type; }).map(function (x) { return x.row; }); }

// Workflow A：情報収集
function collect_(now) {
  var out = {};
  out['Read Settings'] = readSheet_('settings');
  out['Read Items'] = readSheet_('items');
  var plan = __NODES.collect_plan.run(ctx_(out, readSheet_('sources'), now), L, {});
  out['Plan Fetch'] = plan;
  if (plan.length === 0) return { fetched: 0 };
  var responses = plan.map(function (p, i) { if (i) Utilities.sleep(1000); return fetchHttp_(p.url, p.user_agent); });
  var res = __NODES.collect_parse.run(ctx_(out, responses, now), L, {});
  appendRows_('items', pick_(res, 'item'));
  updateRows_('sources', 'source_id', pick_(res, 'source'));
  appendRows_('errors', pick_(res, 'error'));
  appendRows_('run_log', pick_(res, 'run'));
  return { new_items: pick_(res, 'item').length };
}

// Workflow B：AI 分析
function analyze_(now) {
  var started = Date.now();
  var out = {};
  out['Read Settings'] = readSheet_('settings');
  out['Read Cost Log'] = readSheet_('cost_log');
  out['Read Items'] = readSheet_('items');
  var settings = L.loadSettings(L.fromRows(out['Read Settings'])).settings;
  var provider = settings.ai_provider === 'openai' ? 'openai' : 'gemini';
  var select = __NODES.analyze_select.run(ctx_(out, out['Read Items'], now), L, { provider: provider });
  out['Select Targets'] = select;
  if (select.length === 0) return { analyzed: 0 };

  var robots = select.map(function (p) { return fetchRobots_(p.url, p.user_agent); });
  out['Robots Decision'] = __NODES.robots_decide.run(ctx_(out, robots, now), L, { prev: 'Select Targets', urlField: 'fetch_url', prefix: 'page' });
  var pages = out['Robots Decision'].map(function (p, i) { if (i && p.url) Utilities.sleep(1500); return fetchHttp_(p.url, p.user_agent); });
  var requests = __NODES.analyze_build_request.run(ctx_(out, pages, now), L, {});

  // AI 呼び出し（時間切れ・回数制限に達したら、残りは「未評価」のまま次回へ）
  var responses = [];
  var stopReason = '';
  for (var i = 0; i < requests.length; i++) {
    if (Date.now() - started > MAX_RUN_MS) { stopReason = '実行時間の上限に近づいたため'; break; }
    var r = requests[i];
    if (r.skip_ai) { responses.push({ error: { message: 'skip' } }); continue; }
    var ai = callAi_(r.openai_request, settings, provider);
    if (ai.rateLimited) { stopReason = 'AIの回数制限（HTTP 429）に達したため'; break; }
    responses.push(ai.json);
    Utilities.sleep(settings.ai_call_interval_ms || 0);
  }
  out['Build AI Request'] = requests.slice(0, responses.length);
  var extra = [];
  if (stopReason) {
    extra.push(L.toRow('errors', { timestamp: L.toJstIso(now), workflow: 'B_analyze', stage: 'ai_limit', source_id: '', item_id: '',
      message: stopReason + '、' + (requests.length - responses.length) + '件を次回に繰り越し', detail: '' }));
  }
  if (responses.length === 0) { appendRows_('errors', extra); return { analyzed: 0 }; }

  out['Validate Extraction'] = __NODES.analyze_evaluate.run(ctx_(out, responses, now), L, {});
  var offRobots = out['Validate Extraction'].map(function (p) { return fetchRobots_(p.url, p.user_agent); });
  out['Official Robots Decision'] = __NODES.robots_decide.run(ctx_(out, offRobots, now), L, { prev: 'Validate Extraction', urlField: 'official_url', prefix: 'official' });
  var offPages = out['Official Robots Decision'].map(function (p) { return fetchHttp_(p.url, p.user_agent); });
  var fin = __NODES.analyze_finalize.run(ctx_(out, offPages, now), L, { provider: provider });

  updateRows_('items', 'item_id', pick_(fin, 'item_update'));
  appendRows_('cost_log', pick_(fin, 'cost'));
  appendRows_('errors', pick_(fin, 'error').concat(extra));
  appendRows_('run_log', pick_(fin, 'run'));
  return { analyzed: responses.length };
}

// Workflow C：承認管理
function approval_(now) {
  var out = {};
  out['Read Settings'] = readSheet_('settings');
  out['Read Cost Log'] = readSheet_('cost_log');
  var res = __NODES.approval_manage.run(ctx_(out, readSheet_('items'), now), L, {});
  updateRows_('items', 'item_id', pick_(res, 'item_update'));
  appendRows_('errors', pick_(res, 'error'));
  appendRows_('run_log', pick_(res, 'run'));
  return { updated: pick_(res, 'item_update').length };
}

// ---------------- HTTP ----------------
// n8n の HTTP Request ノード（fullResponse）と同じ形 { statusCode, body, headers } / { error } を返す
function fetchHttp_(url, ua) {
  if (!url) return { error: { message: 'skip' } };
  try {
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, validateHttpsCertificates: true,
      headers: { 'User-Agent': ua || L.DEFAULT_SETTINGS.user_agent } });
    var headers = res.getHeaders() || {};
    return { statusCode: res.getResponseCode(), headers: headers, body: decodeBody_(res, headers) };
  } catch (e) {
    return { error: { message: String(e && e.message || e) } };
  }
}

// robots.txt は 6 時間キャッシュ（同じサイトに何度もアクセスしない）
function fetchRobots_(url, ua) {
  if (!url) return { error: { message: 'skip' } };
  var cache = CacheService.getScriptCache();
  var key = 'robots:' + L.hashKey(url);
  var hit = cache.get(key);
  if (hit) { try { return JSON.parse(hit); } catch (e) { /* 再取得 */ } }
  var r = fetchHttp_(url, ua);
  var slim = r.error ? r : { statusCode: r.statusCode, body: String(r.body || '').slice(0, 50000), headers: {} };
  try { cache.put(key, JSON.stringify(slim), 6 * 3600); } catch (e) { /* 大きすぎる場合はキャッシュしない */ }
  return slim;
}

// 文字コード判定（Content-Type → XML 宣言 / meta charset → UTF-8）。Shift_JIS・EUC-JP のフィードにも対応
function decodeBody_(res, headers) {
  var ct = '';
  Object.keys(headers).forEach(function (k) { if (k.toLowerCase() === 'content-type') ct = String(headers[k]); });
  var m = ct.match(/charset=["']?([\w-]+)/i);
  var charset = m ? m[1] : '';
  if (!charset) {
    var bytes = res.getBlob().getBytes();
    var head = '';
    for (var i = 0; i < Math.min(bytes.length, 2048); i++) { var b = bytes[i] & 0xff; head += b < 128 ? String.fromCharCode(b) : ' '; }
    var m2 = head.match(/encoding=["']([\w-]+)["']/i) || head.match(/<meta[^>]+charset=["']?([\w-]+)/i);
    charset = m2 ? m2[1] : 'UTF-8';
  }
  var norm = charset.toLowerCase();
  if (norm === 'shift-jis' || norm === 'sjis' || norm === 'x-sjis' || norm === 'windows-31j' || norm === 'cp932') charset = 'Shift_JIS';
  try { return res.getContentText(charset); } catch (e) { return res.getContentText('UTF-8'); }
}

// ---------------- AI ----------------
// Gemini で試すモデルの順番（モデル名の変更・提供終了に自動で追従する）
var GEMINI_FALLBACK_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'];

function geminiModels_(settings) {
  var props = PropertiesService.getScriptProperties();
  var list = [props.getProperty('GEMINI_MODEL_OK'), settings.gemini_model].concat(GEMINI_FALLBACK_MODELS);
  var seen = {};
  return list.filter(function (m) { if (!m || seen[m]) return false; seen[m] = true; return true; });
}

function postJson_(url, headers, payload) {
  try {
    var res = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: headers,
      payload: JSON.stringify(payload), muteHttpExceptions: true });
    return { code: res.getResponseCode(), body: L.safeJsonParse(res.getContentText('UTF-8'), null) };
  } catch (e) {
    return { code: 0, body: null, netError: String(e && e.message || e) };
  }
}

function errText_(r) {
  if (r.netError) return '通信エラー: ' + r.netError;
  var e = r.body && r.body.error;
  return 'HTTP ' + r.code + ': ' + (e ? (e.message || e.status) : '応答なし');
}

/** API エラーを分類して日本語の説明を付ける */
function classifyAiError_(r) {
  var msg = errText_(r);
  var low = msg.toLowerCase();
  if (r.code === 429) return { kind: 'rate', msg: msg };
  if (/api key not valid|api_key_invalid|permission_denied|unauthenticated|incorrect api key/.test(low) || r.code === 401 || r.code === 403) {
    return { kind: 'key', msg: 'APIキーが無効か、権限がありません（メニュー「② Gemini APIキーを設定」でキーを貼り直してください）: ' + msg };
  }
  if (r.code === 404 || /not found|is not supported|no longer available|deprecated/.test(low)) return { kind: 'model', msg: msg };
  if (r.code === 400 && /schema|response_schema|responseschema|too many states|nesting|enum|property/.test(low)) return { kind: 'schema', msg: msg };
  if (r.code === 400 && /location is not supported|user location/.test(low)) return { kind: 'region', msg: 'この地域では Gemini API の無料枠が使えません: ' + msg };
  if (r.code === 500 || r.code === 503 || r.code === 0) return { kind: 'temporary', msg: msg };
  return { kind: 'other', msg: msg };
}

// 戻り値: { json: OpenAI 形式の応答 or { error }, rateLimited }
function callAi_(openaiRequest, settings, provider) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty(provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY');
  if (!key) return { json: { error: { message: (provider === 'openai' ? 'OpenAI' : 'Gemini') + ' APIキーが未設定（メニュー「節約ボット」→ APIキーを設定）' } } };

  if (provider === 'openai') {
    for (var a = 0; a < 2; a++) {
      var r = postJson_('https://api.openai.com/v1/chat/completions', { Authorization: 'Bearer ' + key }, openaiRequest);
      if (r.code >= 200 && r.code < 300) return { json: r.body };
      var c = classifyAiError_(r);
      if (c.kind === 'rate') return { rateLimited: true, json: null };
      if (c.kind === 'temporary' && a === 0) { Utilities.sleep(5000); continue; }
      return { json: { error: { message: c.msg } } };
    }
  }

  var headers = { 'x-goog-api-key': key };
  var useSchema = props.getProperty('GEMINI_NO_SCHEMA') !== '1';
  var models = geminiModels_(settings);
  var lastMsg = '';
  var tries = 0;
  for (var i = 0; i < models.length && tries < 8; i++) {
    var model = models[i];
    for (var attempt = 0; attempt < 3 && tries < 8; attempt++) {
      tries++;
      var payload = L.toGeminiRequest(openaiRequest, settings);
      if (!useSchema) delete payload.generationConfig.responseSchema;
      var res = postJson_(L.geminiEndpoint(model), headers, payload);
      if (res.code >= 200 && res.code < 300) {
        if (props.getProperty('GEMINI_MODEL_OK') !== model) props.setProperty('GEMINI_MODEL_OK', model);
        return { json: L.geminiToChatResponse(res.body, model) };
      }
      var cls = classifyAiError_(res);
      lastMsg = cls.msg;
      if (cls.kind === 'rate') return { rateLimited: true, json: null };
      if (cls.kind === 'schema' && useSchema) {
        // 応答形式の指定が受け付けられない → 指定なし（JSON 出力のみ）で再試行。形式はプログラム側で検証する
        useSchema = false;
        props.setProperty('GEMINI_NO_SCHEMA', '1');
        continue;
      }
      if (cls.kind === 'temporary' && attempt === 0) { Utilities.sleep(5000); continue; }
      break; // model → 次のモデル / key・region・other → 終了
    }
    if (!/HTTP 404|not found|is not supported|no longer available|deprecated/i.test(lastMsg)) break;
  }
  return { json: { error: { message: lastMsg || 'AIサーバーが一時的に利用できない' } } };
}

// ---------------- 診断 ----------------
// メニュー「診断」：APIキー・モデル・応答形式を実際に 1 回だけ試し、原因をそのまま表示する
function diagnose() {
  var lines = [];
  var settings = L.loadSettings(L.fromRows(readSheet_('settings'))).settings;
  var props = PropertiesService.getScriptProperties();
  var provider = settings.ai_provider === 'openai' ? 'openai' : 'gemini';
  lines.push('AI: ' + provider + ' / 設定モデル: ' + (provider === 'openai' ? settings.openai_model : settings.gemini_model) +
    ' / 動作確認済みモデル: ' + (props.getProperty('GEMINI_MODEL_OK') || 'なし') + ' / 形式指定: ' + (props.getProperty('GEMINI_NO_SCHEMA') === '1' ? 'オフ' : 'オン'));
  var keyName = provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
  var key = props.getProperty(keyName);
  lines.push('APIキー: ' + (key ? '設定済み（末尾 ' + key.slice(-4) + '、' + key.length + '文字）' : '未設定'));
  if (key) {
    var req = L.buildExtractionRequest({
      item: { title: '診断テスト', link: 'https://example.com/test', source_name: '診断', source_trust: 'media', genre: 'other' },
      sourceText: 'テスト社は「テスト還元祭」を12月31日まで実施する。期間中、決済額の10%をテストポイントで還元する。付与上限は500ポイント。',
      links: [], settings: settings, today: L.jstDate(new Date()),
    });
    var r = callAi_(req, settings, provider);
    if (r.rateLimited) lines.push('AI呼び出し: 回数制限（HTTP 429）。無料枠の上限に達しています。時間をおけば自動で再開します。');
    else {
      var parsed = L.parseChatResponse(r.json);
      lines.push('AI呼び出し: ' + (parsed.ok ? '成功' : '失敗 → ' + parsed.error));
      if (parsed.ok) {
        var v = L.validateExtraction(parsed.data, { sourceText: req.messages[1].content, allowedUrls: [], articleUrl: 'https://example.com/test' });
        lines.push('抽出結果の検証: ' + (v.critical ? 'NG' : 'OK') + (v.issues.length ? '（' + v.issues.slice(0, 2).join(' / ') + '）' : ''));
        var rw = (parsed.data.rewards || [])[0] || {};
        lines.push('AIの抽出内容: キャンペーン名=' + parsed.data.campaign_name + ' / 還元率=' + rw.rate_percent + ' / 上限=' + rw.cap_yen +
          ' / 引用=「' + String(rw.evidence || '').slice(0, 80) + '」');
      }
      lines.push('使用モデル: ' + (props.getProperty('GEMINI_MODEL_OK') || '-') + ' / 形式指定: ' + (props.getProperty('GEMINI_NO_SCHEMA') === '1' ? 'オフ' : 'オン'));
    }
  }
  var items = L.fromRows(readSheet_('items'));
  var counts = {};
  items.forEach(function (it) { counts[it.status] = (counts[it.status] || 0) + 1; });
  lines.push('件数: ' + Object.keys(counts).map(function (k) { return k + ' ' + counts[k]; }).join('、'));
  var errMsgs = {};
  items.filter(function (it) { return it.status === 'エラー' && it.error_message; }).forEach(function (it) {
    var m = String(it.error_message).slice(0, 120); errMsgs[m] = (errMsgs[m] || 0) + 1;
  });
  Object.keys(errMsgs).slice(0, 3).forEach(function (m) { lines.push('エラー行の理由（' + errMsgs[m] + '件）: ' + m); });
  var errs = L.fromRows(readSheet_('errors')).slice(-3);
  errs.forEach(function (e) { lines.push('最近のerrors: [' + e.workflow + '/' + e.stage + '] ' + String(e.message).slice(0, 120)); });
  var cost = L.fromRows(readSheet_('cost_log'));
  var allowance = L.budgetAllowance(cost, L.jstMonth(new Date()), settings, L.jstDate(new Date()), provider);
  lines.push('今日のAI評価: ' + allowance.calls_today + '件 / 上限 ' + settings.ai_daily_max_items + '件 → 今回評価できる件数: ' + allowance.max_items);
  var limits = L.fromRows(readSheet_('errors')).filter(function (e) { return e.stage === 'ai_limit' && String(e.timestamp).slice(0, 10) === L.jstDate(new Date()); });
  if (limits.length) lines.push('今日の繰り越し: ' + limits.length + '回（' + String(limits[limits.length - 1].message).slice(0, 60) + '）');
  var triggers = ScriptApp.getProjectTriggers().filter(function (t) { return HANDLERS.indexOf(t.getHandlerFunction()) >= 0; }).length;
  lines.push('自動実行: ' + (triggers ? 'オン' : 'オフ（メニュー「自動実行を開始」）'));
  return lines.join('\n');
}

function menuDiagnose() {
  SpreadsheetApp.getUi().alert('診断結果（この文章をそのままコピーして相談できます）\n\n' + diagnose());
}

// 無料枠向けのおすすめ値（費用 0 円のため件数を増やし、収集量を減らして評価が追いつくようにする）
var FREE_TIER_SETTINGS = { ai_daily_max_items: 150, max_items_per_run: 15, backlog_days: 4 };
var FREE_TIER_SOURCE_MAX = { prtimes_all: 5, ktai_watch: 6, travel_watch: 4, impress_watch: 4, itmedia_mobile: 6, itmedia_business: 3, kakaku_mag: 3, jgrants: 3 };

function applyFreeTierSettings() {
  var changes = [];
  var settingsRows = readSheet_('settings');
  var upd = [];
  Object.keys(FREE_TIER_SETTINGS).forEach(function (k) {
    var row = settingsRows.filter(function (r) { return String(r.key) === k; })[0];
    if (row && String(row.value) !== String(FREE_TIER_SETTINGS[k])) {
      upd.push({ key: k, value: FREE_TIER_SETTINGS[k] });
      changes.push(k + ': ' + row.value + ' → ' + FREE_TIER_SETTINGS[k]);
    }
  });
  updateRows_('settings', 'key', upd);
  var srcUpd = [];
  readSheet_('sources').forEach(function (r) {
    var v = FREE_TIER_SOURCE_MAX[r.source_id];
    if (v !== undefined && Number(r.max_items) > v) { srcUpd.push({ source_id: r.source_id, max_items: v }); changes.push(r.source_id + ' の取得上限: ' + r.max_items + ' → ' + v); }
  });
  updateRows_('sources', 'source_id', srcUpd);
  // 自動実行中なら、AI 分析を 1 時間ごとにし直す
  if (ScriptApp.getProjectTriggers().some(function (t) { return HANDLERS.indexOf(t.getHandlerFunction()) >= 0; })) {
    removeTriggers_();
    ScriptApp.newTrigger('runCollect').timeBased().everyHours(2).create();
    ScriptApp.newTrigger('runAnalyze').timeBased().everyHours(1).create();
    ScriptApp.newTrigger('runApproval').timeBased().atHour(7).nearMinute(10).everyDays(1).inTimezone('Asia/Tokyo').create();
    changes.push('AI分析の自動実行: 1時間ごと');
  }
  return changes;
}

function menuApplyFreeTierSettings() {
  var c = applyFreeTierSettings();
  SpreadsheetApp.getUi().alert(c.length ? 'おすすめ設定を適用しました。\n' + c.join('\n') : 'すでにおすすめ設定です。');
}

/** エラーになった行を「未評価」に戻し、すぐ再評価できるようにする */
function menuRetryErrors() {
  var items = L.fromRows(readSheet_('items')).filter(function (r) { return r.status === 'エラー'; });
  var now = L.toJstIso(new Date());
  updateRows_('items', 'item_id', items.map(function (r) { return { item_id: r.item_id, status: '未評価', retry_count: 0, error_message: '', updated_at: now }; }));
  SpreadsheetApp.getUi().alert(items.length + '件を「未評価」に戻しました。「今すぐAI分析」で再評価できます。');
}

// ---------------- シート ----------------
function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('シート「' + name + '」がありません。メニュー「節約ボット」→「① 初期設定」を実行してください');
  return sh;
}

function header_(sh) {
  var lastCol = sh.getLastColumn();
  if (lastCol < 1) return [];
  return sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).trim(); });
}

/** シートを読み、見出しをキーにしたオブジェクトの配列にする（日付セルは日本時間の文字列に変換） */
function readSheet_(name) {
  var sh = sheet_(name);
  var lastRow = sh.getLastRow();
  var header = header_(sh);
  if (lastRow < 2 || header.length === 0) return [];
  var values = sh.getRange(2, 1, lastRow - 1, header.length).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var v = values[i];
    if (v.every(function (c) { return c === '' || c === null; })) continue;
    var o = { row_number: i + 2 };
    for (var j = 0; j < header.length; j++) {
      if (!header[j]) continue;
      var c = v[j];
      if (Object.prototype.toString.call(c) === '[object Date]') c = isNaN(c.getTime()) ? '' : L.toJstIso(new Date(c.getTime()));
      o[header[j]] = c;
    }
    rows.push(o);
  }
  return rows;
}

/** セルに書く値：数式・日付への自動変換を防ぐ（先頭に ' を付けると文字列として保存される） */
function cell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'object') v = JSON.stringify(v);
  var s = String(v);
  if (/^[=+\-@']/.test(s) || /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(s) || /^\d+[\/:]\d+/.test(s)) return "'" + s;
  return s;
}

function appendRows_(name, rows) {
  if (!rows || rows.length === 0) return;
  var sh = sheet_(name);
  var header = header_(sh);
  var values = rows.map(function (r) { return header.map(function (h) { return h in r ? cell_(r[h]) : ''; }); });
  sh.getRange(sh.getLastRow() + 1, 1, values.length, header.length).setValues(values);
}

/** key 列が一致する行の、渡された列だけを更新する（渡していない列は人間の編集を保持） */
function updateRows_(name, key, rows) {
  if (!rows || rows.length === 0) return;
  var sh = sheet_(name);
  var header = header_(sh);
  var keyCol = header.indexOf(key);
  if (keyCol < 0) throw new Error('シート「' + name + '」に列「' + key + '」がありません');
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return;
  var keys = sh.getRange(2, keyCol + 1, lastRow - 1, 1).getValues().map(function (r) { return String(r[0]); });
  rows.forEach(function (r) {
    var idx = keys.indexOf(String(r[key]));
    if (idx < 0) return;
    var range = sh.getRange(idx + 2, 1, 1, header.length);
    var cur = range.getValues()[0];
    var changed = false;
    header.forEach(function (h, j) {
      if (h === key || !(h in r) || r[h] === undefined || r[h] === null) return;
      cur[j] = cell_(r[h]); changed = true;
    });
    if (changed) range.setValues([cur]);
  });
}

// ---------------- 初期設定 ----------------
// 不足しているシート・見出し・設定キー・情報源を追加する。既存のデータは削除・上書きしない。
function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var log = [];
  Object.keys(L.SHEETS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) { sh = ss.insertSheet(name); log.push('シート作成: ' + name); }
    var want = L.SHEETS[name];
    var cur = header_(sh).filter(String);
    if (cur.length === 0) sh.getRange(1, 1, 1, want.length).setValues([want]);
    else {
      var missing = want.filter(function (h) { return cur.indexOf(h) < 0; });
      if (missing.length) { sh.getRange(1, cur.length + 1, 1, missing.length).setValues([missing]); log.push(name + ' に列を追加: ' + missing.join(', ')); }
    }
    sh.setFrozenRows(1);
  });
  // 設定キーの不足分（既存の値は変更しない）
  var have = readSheet_('settings').map(function (r) { return String(r.key); });
  var addSettings = __SETUP.settings.filter(function (r) { return have.indexOf(r[0]) < 0; });
  if (addSettings.length) {
    appendRows_('settings', addSettings.map(function (r) { return { key: r[0], value: r[1], description: r[2] }; }));
    log.push('設定を追加: ' + addSettings.map(function (r) { return r[0]; }).join(', '));
  }
  // 情報源（sources が空のときだけ初期値を入れる）
  if (readSheet_('sources').length === 0) { appendRows_('sources', __SETUP.sources); log.push('情報源を ' + __SETUP.sources.length + ' 件登録'); }
  // ステータスのプルダウン
  var items = ss.getSheetByName('items');
  var statusCol = header_(items).indexOf('status') + 1;
  if (statusCol > 0) {
    var rule = SpreadsheetApp.newDataValidation().requireValueInList(L.ALL_STATUSES, true).setAllowInvalid(false).build();
    items.getRange(2, statusCol, Math.max(items.getMaxRows() - 1, 1), 1).setDataValidation(rule);
  }
  // 承認作業用ビュー
  Object.keys(__SETUP.views).forEach(function (name) {
    var v = __SETUP.views[name];
    var sh = ss.getSheetByName(name);
    if (!sh) { sh = ss.insertSheet(name); log.push('ビュー作成: ' + name); }
    sh.getRange(1, 1, 1, v.header.length).setValues([v.header]);
    sh.getRange(2, 1).setFormula(v.formula);
    sh.setFrozenRows(1);
  });
  if (log.length === 0) log.push('追加が必要なものはありませんでした');
  return log;
}
