'use strict';
/* 用 jsdom 模拟界面运行：初始化、添加账号、分组、隐藏/显示、取码、复制、导入。 */
const fs = require('fs');
const path = require('path');
const toolsRequire = require('module').createRequire(
  path.join(__dirname, '..', '..', '2fa-windows-app', 'build', 'tools', 'package.json')
);
const { JSDOM } = toolsRequire('jsdom');

const html = fs.readFileSync(path.join(__dirname, '..', 'ui', 'index.html'), 'utf8');

let failures = 0;
function check(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let savedAccounts = null;
  let clipboard = '';
  const errors = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'file:///app/index.html',
    pretendToBeVisual: true,
    beforeParse(window) {
      const handlers = {
        load_data: async () => ({ accounts: [], dataPath: 'D:\\2FA\\data.json', source: 'portable', recovered: false, corrupted: false }),
        save_data: async ({ accounts }) => { savedAccounts = JSON.parse(JSON.stringify(accounts)); return { ok: true, dataPath: 'D:\\2FA\\data.json', source: 'portable' }; },
        copy_text: async ({ text }) => { clipboard = text; return { ok: true }; },
        export_json: async () => ({ ok: true, filePath: 'D:\\backup.json' }),
        import_json: async () => ({
          ok: true,
          text: JSON.stringify([
            { accountName: 'carol', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', platform: 'Google', password: 'pw3' },
            { account: 'alice', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', platform: 'GitHub' },
            { junk: true },
          ]),
        }),
        app_info: async () => ({ version: '1.0.0', dataPath: 'D:\\2FA\\data.json', source: 'portable' }),
      };
      window.__TAURI__ = { core: { invoke: (cmd, args) => handlers[cmd](args || {}) } };
      window.addEventListener('error', (e) => errors.push(String(e.message || e.error)));
    },
  });
  const { window } = dom;
  const { document } = window;
  await sleep(120);

  check('初始化无报错', errors.length === 0);
  check('空状态显示', document.body.textContent.includes('暂无保存的账号'));
  check('数据路径显示', document.getElementById('dataPathLabel').textContent.includes('data.json'));

  // 添加账号（GitHub / alice，密钥为 RFC 测试密钥的 Base32）
  document.getElementById('addBtn').click();
  check('添加弹窗打开', document.getElementById('editOverlay').className.includes('show'));
  check('表单无账号名字段', !document.getElementById('editOverlay').textContent.includes('账号名'));
  document.getElementById('fPlatform').value = 'GitHub';
  document.getElementById('fAccount').value = 'alice';
  document.getElementById('fPassword').value = 'secret-pw';
  document.getElementById('fSecret').value = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  document.getElementById('fNote').value = '主账号';
  document.getElementById('editSaveBtn').click();
  await sleep(80);
  check('保存到数据层', savedAccounts && savedAccounts.length === 1 && savedAccounts[0].account === 'alice');
  check('分组标题 GitHub', document.body.textContent.includes('GitHub') && document.body.textContent.includes('1 个账号'));
  check('密码默认隐藏', !document.body.innerHTML.includes('secret-pw') || document.body.textContent.includes('••••••••'));
  check('动态码初始占位', document.body.textContent.includes('--- ---') && document.body.textContent.includes('未获取'));
  check('获取动态码按钮存在', !!document.querySelector('[data-action="get-code"]'));

  // 点获取动态码 -> 显示 6 位码并复制
  document.querySelector('[data-action="get-code"]').click();
  await sleep(120);
  const codeEl = document.querySelector('.code-value');
  check('取码显示 6 位数字', !!codeEl && /^\d{6}$/.test(codeEl.textContent.trim()));
  check('取码自动复制', /^\d{6}$/.test(clipboard));
  check('toast 提示已获取并复制', document.getElementById('toast').textContent.includes('已获取并复制动态码'));

  // 眼睛显示密码
  document.querySelector('[data-action="toggle"][data-field="password"]').click();
  await sleep(30);
  check('点眼睛显示密码', document.body.textContent.includes('secret-pw'));
  document.getElementById('hideAllBtn').click();
  await sleep(30);
  check('全部隐藏后密码不可见', !document.querySelector('tbody').textContent.includes('secret-pw'));

  // 隐藏状态复制密钥
  document.querySelector('[data-action="copy-field"][data-field="secret"]').click();
  await sleep(30);
  check('隐藏时复制密钥原文', clipboard === 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');

  // 快速取码
  document.getElementById('quickSecret').value = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  document.getElementById('quickQueryBtn').click();
  await sleep(120);
  check('快速取码出码', /^\d{6}$/.test(document.getElementById('quickCode').textContent.trim()));
  document.getElementById('quickSecret').value = '!!!bad!!!';
  document.getElementById('quickQueryBtn').click();
  await sleep(60);
  check('快速取码无效密钥报错', document.getElementById('quickError').style.display === 'block');

  // 导入（1 条新 + 1 条重复 + 1 条无效）
  document.getElementById('importBtn').click();
  await sleep(120);
  check('导入后共 2 个账号（重复跳过）', savedAccounts && savedAccounts.length === 2);
  check('导入的 Google 分组出现', document.body.textContent.includes('Google'));
  check('accountName 映射为账号', document.body.textContent.includes('carol'));

  // 搜索
  const search = document.getElementById('searchInput');
  search.value = 'carol';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(30);
  check('搜索只显示匹配', document.body.textContent.includes('carol') && !document.querySelector('tbody').textContent.includes('alice'));

  check('全程无 JS 报错', errors.length === 0);
  if (errors.length) console.log(errors);
  window.close();
  console.log(failures === 0 ? '\n全部通过' : '\n失败 ' + failures + ' 项');
  process.exit(failures === 0 ? 0 : 1);
})();
