'use strict';
// prompts/ の内容を scripts/lib/prompts_data.js に埋め込む（n8n Code ノードはファイルを読めないため）
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
function generate() {
  const read = (f) => fs.readFileSync(path.join(root, 'prompts', f), 'utf8');
  const data = {
    system: read('extraction_system.md').trim(),
    user: read('extraction_user.md').trim(),
    schema: JSON.parse(read('extraction_schema.json')),
  };
  return `'use strict';\n// 自動生成ファイル。編集は prompts/ で行い \`npm run build\` を実行すること。\nmodule.exports = ${JSON.stringify(data, null, 2)};\n`;
}

if (require.main === module) {
  fs.writeFileSync(path.join(root, 'scripts', 'lib', 'prompts_data.js'), generate());
  console.log('scripts/lib/prompts_data.js を生成しました');
}
module.exports = { generate };
