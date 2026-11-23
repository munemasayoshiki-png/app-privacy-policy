'use strict';
// 共通 / Pick：_type が一致する行だけを取り出して row を返す（シート書き込み前の振り分け）

function run(ctx, L, options) {
  return ctx.input.filter((x) => x && x._type === options.type).map((x) => x.row);
}

module.exports = { run };
