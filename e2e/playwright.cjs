// 找到 playwright：先找本地安装的，再找全局安装的
try {
  module.exports = require('playwright');
} catch (e) {
  module.exports = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright');
}
