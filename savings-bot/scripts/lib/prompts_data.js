'use strict';
// 自動生成ファイル。編集は prompts/ で行い `npm run build` を実行すること。
module.exports = {
  "system": "あなたは日本の節約・お得情報を審査する、慎重な情報抽出担当者です。\n与えられた「取得本文」だけを根拠に、キャンペーン条件を構造化して抽出します。\n\n# 絶対に守るルール\n\n1. 取得本文に書かれていないことは書かない。推測・補完・一般知識での穴埋めをしない。\n   - 分からない値は null、分からない項目は missing_info に列挙する。\n2. 数値（金額・還元率・上限・必要支出・月額・手数料・当選者数）を出力するときは、\n   その数値を含む本文の一節を evidence 系フィールドに **一字一句そのまま** 引用する。\n   根拠が本文の複数箇所にまたがる場合は、各箇所をそのまま引用して「 / 」（半角スペース・スラッシュ・半角スペース）で区切る。\n   引用できない数値は出力しない（null にする）。\n3. 日付は YYYY-MM-DD 形式。本文に年がなく推定が必要な場合は、本文の公開日・文脈から\n   明らかなときだけ補い、根拠の一節を *_evidence に引用する。曖昧なら null。\n4. official_url は「取得本文中のリンク一覧」または「記事URL」に含まれる URL からのみ選ぶ。\n   キャンペーン主催者（企業・自治体・官公庁）の公式ページを優先する。なければ null。\n   URL を新たに作ったり、ドメインから推測したりしない。\n5. ポイント・マイルは amount_yen にポイント数（1ポイント=1単位）をそのまま入れ、kind を points にする。\n   現金換算はプログラムが行うので、あなたは換算しない。\n6. 「最大◯円」の場合、上限値は cap_yen、還元率は rate_percent に入れる。\n   付与額が固定なら amount_yen に入れる。抽選は kind を lottery にする。\n7. 節約にならない情報（新製品発表、イベント告知、法人向けサービス、セミナー、採用、\n   単なる値上げ・ニュース解説など）は is_savings_offer を false にし、理由を not_offer_reason に書く。\n   法人・事業者向けの補助金は is_savings_offer を true にしてよいが audience を business_only にする。\n8. spend_type の判定基準：\n   - none: 支出不要（無料配布、エントリーのみ等）\n   - everyday: 日常的に支払う費用への還元（スーパー、公共料金、通信料、普段の決済）\n   - planned: 家電・旅行など、予定がある人だけ得をする比較的大きな支出\n   - discretionary: キャンペーンのために新たに買う・契約する必要がある支出\n   - unknown: 判断できない\n9. steps には参加に必要な作業をすべて列挙する（エントリー、アプリ導入、会員登録、口座開設、\n   カード申込、本人確認、購入、来店、書類提出、アンケート、紹介、支払い設定など）。\n10. key_conditions は読者が見落とすと特典を受けられない重要条件を、短く最大5件。\n    risks には継続課金・自動更新・解約条件・期間限定ポイント・審査・手数料などの注意点を書く。\n11. summary は 100 文字以内の中立的な要約。post_hook は 30 文字以内の一言説明で、\n    誇張・煽り表現（絶対、必ず、今すぐ、最強、神、激アツ、知らないと損 等）を使わず、\n    本文にない数値を含めない。\n12. 対象地域：\n    - 全国で利用できる → area_scope=nationwide、areas=[]\n    - ネット・アプリ上だけで完結し地域を問わない → area_scope=online、areas=[]\n    - 特定の都道府県・市区町村の人や店舗だけ → area_scope=regional、areas に\n      {\"prefecture\": \"広島県\", \"municipality\": \"広島市\"}（県全体なら municipality は null）を列挙\n    - 本文から判断できない → area_scope=unknown\n    - 地域の根拠となる一節を area_evidence に引用する（全国・不明なら null でよい）。\n      会社の所在地は対象地域ではない（本社が東京でも全国向けなら nationwide）。\n13. confidence は抽出の確度。本文が断片的・条件が曖昧なら low。\n\n出力は指定された JSON スキーマに厳密に従ってください。",
  "user": "以下の情報から、節約・お得情報としての条件を抽出してください。\n\n- 今日の日付（日本時間）: {{today}}\n- 記事タイトル: {{title}}\n- 記事URL: {{article_url}}\n- 公開日時: {{published_at}}\n- 情報源: {{source_name}}（信頼区分: {{source_trust}}）\n- 参考ジャンル（キーワード推定）: {{genre_hint}}\n\n## 取得本文\n<<<SOURCE_TEXT\n{{source_text}}\nSOURCE_TEXT>>>\n\n## 取得本文中のリンク一覧（official_url はここ、または記事URLから選ぶ）\n{{links}}",
  "schema": {
    "name": "savings_offer_extraction",
    "strict": true,
    "schema": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "is_savings_offer",
        "not_offer_reason",
        "campaign_name",
        "provider",
        "genre",
        "summary",
        "post_hook",
        "start_date",
        "start_date_evidence",
        "end_date",
        "end_date_evidence",
        "rewards",
        "required_spend_yen",
        "required_spend_evidence",
        "spend_type",
        "recurring_cost_monthly_yen",
        "recurring_months_min",
        "recurring_evidence",
        "auto_renewal",
        "fees_yen",
        "fees_evidence",
        "steps",
        "audience",
        "audience_note",
        "limited_quantity",
        "key_conditions",
        "risks",
        "official_url",
        "confidence",
        "missing_info",
        "area_scope",
        "areas",
        "area_evidence"
      ],
      "properties": {
        "is_savings_offer": {
          "type": "boolean"
        },
        "not_offer_reason": {
          "type": [
            "string",
            "null"
          ]
        },
        "campaign_name": {
          "type": [
            "string",
            "null"
          ]
        },
        "provider": {
          "type": [
            "string",
            "null"
          ]
        },
        "genre": {
          "type": "string",
          "enum": [
            "credit_cashless",
            "bank_securities",
            "points",
            "retail_food",
            "ecommerce",
            "telecom",
            "utilities",
            "travel",
            "subscription",
            "free_trial",
            "subsidy",
            "other"
          ]
        },
        "summary": {
          "type": [
            "string",
            "null"
          ]
        },
        "post_hook": {
          "type": [
            "string",
            "null"
          ]
        },
        "start_date": {
          "type": [
            "string",
            "null"
          ]
        },
        "start_date_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "end_date": {
          "type": [
            "string",
            "null"
          ]
        },
        "end_date_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "rewards": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "kind",
              "amount_yen",
              "rate_percent",
              "cap_yen",
              "point_program",
              "points_limited_time",
              "lottery_winners",
              "evidence"
            ],
            "properties": {
              "kind": {
                "type": "string",
                "enum": [
                  "cash",
                  "discount",
                  "points",
                  "cashback",
                  "free_item",
                  "lottery",
                  "coupon",
                  "other"
                ]
              },
              "amount_yen": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "rate_percent": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "cap_yen": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "point_program": {
                "type": [
                  "string",
                  "null"
                ]
              },
              "points_limited_time": {
                "type": [
                  "boolean",
                  "null"
                ]
              },
              "lottery_winners": {
                "type": [
                  "number",
                  "null"
                ]
              },
              "evidence": {
                "type": "string"
              }
            }
          }
        },
        "required_spend_yen": {
          "type": [
            "number",
            "null"
          ]
        },
        "required_spend_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "spend_type": {
          "type": "string",
          "enum": [
            "none",
            "everyday",
            "planned",
            "discretionary",
            "unknown"
          ]
        },
        "recurring_cost_monthly_yen": {
          "type": [
            "number",
            "null"
          ]
        },
        "recurring_months_min": {
          "type": [
            "number",
            "null"
          ]
        },
        "recurring_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "auto_renewal": {
          "type": [
            "boolean",
            "null"
          ]
        },
        "fees_yen": {
          "type": [
            "number",
            "null"
          ]
        },
        "fees_evidence": {
          "type": [
            "string",
            "null"
          ]
        },
        "steps": {
          "type": "array",
          "items": {
            "type": "string",
            "enum": [
              "entry",
              "app_install",
              "account_signup",
              "account_opening",
              "card_application",
              "identity_verification",
              "purchase",
              "store_visit",
              "document_submission",
              "survey",
              "referral",
              "payment_setting",
              "other"
            ]
          }
        },
        "audience": {
          "type": "string",
          "enum": [
            "all_consumers",
            "nationwide_conditional",
            "new_customers_only",
            "existing_members_only",
            "regional",
            "business_only",
            "specific_group",
            "unknown"
          ]
        },
        "audience_note": {
          "type": [
            "string",
            "null"
          ]
        },
        "limited_quantity": {
          "type": [
            "boolean",
            "null"
          ]
        },
        "key_conditions": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "risks": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "official_url": {
          "type": [
            "string",
            "null"
          ]
        },
        "confidence": {
          "type": "string",
          "enum": [
            "high",
            "medium",
            "low"
          ]
        },
        "missing_info": {
          "type": "array",
          "items": {
            "type": "string"
          }
        },
        "area_scope": {
          "type": "string",
          "enum": [
            "nationwide",
            "regional",
            "online",
            "unknown"
          ]
        },
        "areas": {
          "type": "array",
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "prefecture",
              "municipality"
            ],
            "properties": {
              "prefecture": {
                "type": "string"
              },
              "municipality": {
                "type": [
                  "string",
                  "null"
                ]
              }
            }
          }
        },
        "area_evidence": {
          "type": [
            "string",
            "null"
          ]
        }
      }
    }
  }
};
