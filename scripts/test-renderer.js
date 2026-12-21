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
  let savedGroupOrder = null;
  let savedExpandedGroups = null;
  let savedSortMode = null;
  let clipboard = '';
  const errors = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'file:///app/index.html',
    pretendToBeVisual: true,
    beforeParse(window) {
      const handlers = {
        // 预置分组顺序 Google 在 GitHub 前，验证读取后按保存的顺序显示
        load_data: async () => ({ accounts: [], groupOrder: ['Google', 'GitHub'], expandedGroups: [], sortMode: 'free', dataPath: 'D:\\2FA\\data.json', source: 'portable', recovered: false, corrupted: false }),
        save_data: async ({ accounts, groupOrder, expandedGroups, sortMode }) => { savedAccounts = JSON.parse(JSON.stringify(accounts)); savedGroupOrder = JSON.parse(JSON.stringify(groupOrder)); savedExpandedGroups = JSON.parse(JSON.stringify(expandedGroups)); savedSortMode = sortMode; return { ok: true, dataPath: 'D:\\2FA\\data.json', source: 'portable' }; },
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
  check('新增账号后所属分组自动展开', !document.querySelector('.group[data-group="GitHub"]').className.includes('collapsed'));
  check('展开状态已保存', JSON.stringify(savedExpandedGroups) === JSON.stringify(['GitHub']));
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

  // 分组顺序：按保存的 groupOrder 显示（Google 在 GitHub 前），上移/下移可调整并保存
  const groupNames = () => [...document.querySelectorAll('.group-name')].map((e) => e.textContent);
  const sectionCollapsed = (name) =>
    document.querySelector('.group[data-group="' + name + '"]').className.includes('collapsed');
  check('导入的分组默认收起', sectionCollapsed('Google'));
  check('此前展开的分组保持展开', !sectionCollapsed('GitHub'));
  document.querySelector('.group-head[data-group="Google"]').click();
  await sleep(80);
  check('点分组头展开', !sectionCollapsed('Google'));
  check('展开后保存的 expandedGroups 正确',
    JSON.stringify([...savedExpandedGroups].sort()) === JSON.stringify(['GitHub', 'Google']));
  document.querySelector('.group-head[data-group="Google"]').click();
  await sleep(80);
  check('再点分组头收起', sectionCollapsed('Google'));
  check('收起后保存的 expandedGroups 正确', JSON.stringify(savedExpandedGroups) === JSON.stringify(['GitHub']));
  check('分组按保存的顺序显示', JSON.stringify(groupNames()) === JSON.stringify(['Google', 'GitHub']));
  check('第一个分组上移禁用', document.querySelector('[data-action="move-group-up"][data-group="Google"]').disabled);
  check('最后一个分组下移禁用', document.querySelector('[data-action="move-group-down"][data-group="GitHub"]').disabled);
  document.querySelector('[data-action="move-group-up"][data-group="GitHub"]').click();
  await sleep(80);
  check('点上移后分组顺序改变', JSON.stringify(groupNames()) === JSON.stringify(['GitHub', 'Google']));
  check('上移后保存的 groupOrder 正确', JSON.stringify(savedGroupOrder) === JSON.stringify(['GitHub', 'Google']));
  check('点上移不触发分组折叠', !document.querySelector('.group').className.includes('collapsed'));
  document.querySelector('[data-action="move-group-down"][data-group="GitHub"]').click();
  await sleep(80);
  check('点下移后分组顺序恢复', JSON.stringify(groupNames()) === JSON.stringify(['Google', 'GitHub']));
  check('下移后保存的 groupOrder 正确', JSON.stringify(savedGroupOrder) === JSON.stringify(['Google', 'GitHub']));

  // 拖动手柄：每个分组头前面有手柄，点手柄不折叠；拖动可自由调整顺序并保存
  check('每个分组有拖动手柄', document.querySelectorAll('.drag-handle').length === 2);
  const handleOf = (name) => document.querySelector('.drag-handle[data-group="' + name + '"]');
  const sectionOf = (name) => document.querySelector('.group[data-group="' + name + '"]');
  handleOf('Google').click();
  await sleep(30);
  check('点拖动手柄不改变折叠状态', sectionOf('Google').className.includes('collapsed'));
  // Pointer Events 自定义拖拽（jsdom 无 PointerEvent，用 MouseEvent 派发同名事件）
  const pointer = (type, el, clientX, clientY) => {
    const ev = new window.MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0,
      clientX: clientX || 0, clientY: clientY || 0,
    });
    Object.defineProperty(ev, 'pointerId', { value: 1 });
    el.dispatchEvent(ev);
  };
  // jsdom 无布局，给分组桩上矩形：按当前顺序每组高 100、间隔 20
  const stubRects = () => {
    groupNames().forEach((name, i) => {
      const top = i * 120;
      sectionOf(name).getBoundingClientRect = () => ({
        top, bottom: top + 100, height: 100, left: 0, right: 800, width: 800,
      });
    });
  };
  // 当前顺序 Google、GitHub；把 GitHub 拖到 Google 前面
  stubRects();
  pointer('pointerdown', handleOf('GitHub'), 10, 130);
  pointer('pointermove', handleOf('GitHub'), 10, 20);
  check('拖动中分组半透明标记', sectionOf('GitHub').className.includes('dragging'));
  check('拖动中浮动影子跟随', !!document.querySelector('.drag-ghost'));
  check('拖到目标上半部显示插入指示', sectionOf('Google').className.includes('drop-before'));
  pointer('pointerup', handleOf('GitHub'), 10, 20);
  await sleep(80);
  check('拖放后分组顺序改变', JSON.stringify(groupNames()) === JSON.stringify(['GitHub', 'Google']));
  check('拖放后保存的 groupOrder 正确', JSON.stringify(savedGroupOrder) === JSON.stringify(['GitHub', 'Google']));
  check('拖放后影子已移除', !document.querySelector('.drag-ghost'));
  // pointercancel 取消拖动：顺序不变
  stubRects();
  pointer('pointerdown', handleOf('Google'), 10, 130);
  pointer('pointermove', handleOf('Google'), 10, 20);
  check('取消前插入指示已显示', sectionOf('GitHub').className.includes('drop-before'));
  pointer('pointercancel', handleOf('Google'), 10, 20);
  await sleep(80);
  check('pointercancel 后顺序不变', JSON.stringify(groupNames()) === JSON.stringify(['GitHub', 'Google']));
  check('pointercancel 后影子与指示已清理',
    !document.querySelector('.drag-ghost') && !document.querySelector('.drop-before,.drop-after'));
  // Esc 取消拖动：顺序不变
  stubRects();
  pointer('pointerdown', handleOf('Google'), 10, 130);
  pointer('pointermove', handleOf('Google'), 10, 20);
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  pointer('pointerup', handleOf('Google'), 10, 20);
  await sleep(80);
  check('Esc 取消后顺序不变', JSON.stringify(groupNames()) === JSON.stringify(['GitHub', 'Google']));

  // 双模式切换：自由顺序先手动排成 Google、GitHub，切字母模式只改显示不改 groupOrder
  document.querySelector('[data-action="move-group-down"][data-group="GitHub"]').click();
  await sleep(80);
  check('自由排序顺序为 Google、GitHub', JSON.stringify(groupNames()) === JSON.stringify(['Google', 'GitHub']));
  check('自由排序按钮高亮', document.getElementById('sortFreeBtn').className.includes('active') &&
    !document.getElementById('sortAlphaBtn').className.includes('active'));
  document.getElementById('sortAlphaBtn').click();
  await sleep(80);
  check('字母模式按首字母显示', JSON.stringify(groupNames()) === JSON.stringify(['GitHub', 'Google']));
  check('字母模式不改变保存的 groupOrder', JSON.stringify(savedGroupOrder) === JSON.stringify(['Google', 'GitHub']));
  check('字母模式已保存 sortMode', savedSortMode === 'alpha');
  check('字母排序按钮高亮', document.getElementById('sortAlphaBtn').className.includes('active') &&
    !document.getElementById('sortFreeBtn').className.includes('active'));
  check('字母模式拖动手柄禁用并提示',
    [...document.querySelectorAll('.drag-handle')].every((h) =>
      h.className.includes('disabled') && h.title.includes('切回自由排序')));
  check('字母模式上移/下移禁用',
    [...document.querySelectorAll('[data-action="move-group-up"],[data-action="move-group-down"]')]
      .every((b) => b.disabled));
  stubRects();
  pointer('pointerdown', handleOf('Google'), 10, 130);
  pointer('pointermove', handleOf('Google'), 10, 20);
  pointer('pointerup', handleOf('Google'), 10, 20);
  await sleep(50);
  check('字母模式拖动无效且顺序不变',
    JSON.stringify(groupNames()) === JSON.stringify(['GitHub', 'Google']) &&
    JSON.stringify(savedGroupOrder) === JSON.stringify(['Google', 'GitHub']) &&
    !document.querySelector('.drag-ghost'));
  document.getElementById('sortFreeBtn').click();
  await sleep(80);
  check('切回自由排序恢复原顺序', JSON.stringify(groupNames()) === JSON.stringify(['Google', 'GitHub']));
  check('自由模式已保存 sortMode', savedSortMode === 'free');
  check('切回自由后手柄恢复可用',
    [...document.querySelectorAll('.drag-handle')].every((h) => !h.className.includes('disabled')));

  // 未分类：新分组追加自由顺序末尾；字母模式显示时放最后且不改 groupOrder
  document.getElementById('addBtn').click();
  await sleep(30);
  document.getElementById('fPlatform').value = '';
  document.getElementById('fAccount').value = 'dave';
  document.getElementById('editSaveBtn').click();
  await sleep(80);
  check('未分类分组出现', groupNames().includes('未分类'));
  check('新增未分类账号后该分组自动展开', !sectionCollapsed('未分类') && savedExpandedGroups.includes('未分类'));
  check('新分组排自由顺序末尾',
    JSON.stringify(groupNames()) === JSON.stringify(['Google', 'GitHub', '未分类']) &&
    JSON.stringify(savedGroupOrder) === JSON.stringify(['Google', 'GitHub', '未分类']));
  document.getElementById('sortAlphaBtn').click();
  await sleep(80);
  check('字母模式未分类放最后且 groupOrder 不变',
    JSON.stringify(groupNames()) === JSON.stringify(['GitHub', 'Google', '未分类']) &&
    JSON.stringify(savedGroupOrder) === JSON.stringify(['Google', 'GitHub', '未分类']));

  // 字母模式新增分组：按字母位置显示，切回自由排末尾
  document.getElementById('addBtn').click();
  await sleep(30);
  document.getElementById('fPlatform').value = 'Apple';
  document.getElementById('fAccount').value = 'erin';
  document.getElementById('editSaveBtn').click();
  await sleep(80);
  check('字母模式新分组按字母位置显示',
    JSON.stringify(groupNames()) === JSON.stringify(['Apple', 'GitHub', 'Google', '未分类']));
  check('字母模式新增不写乱 groupOrder（新分组追加末尾）',
    JSON.stringify(savedGroupOrder) === JSON.stringify(['Google', 'GitHub', '未分类', 'Apple']) &&
    savedSortMode === 'alpha');
  document.getElementById('sortFreeBtn').click();
  await sleep(80);
  check('切回自由新分组在末尾、原顺序恢复',
    JSON.stringify(groupNames()) === JSON.stringify(['Google', 'GitHub', '未分类', 'Apple']));

  // 弹窗误关：在弹窗内按下（框选文字）拖到遮罩上松开，不应关闭；按下+松开都在遮罩上才关闭
  const mouse = (type, el) => el.dispatchEvent(new window.MouseEvent(type, { bubbles: true }));
  document.getElementById('addBtn').click();
  await sleep(30);
  const editOverlay = document.getElementById('editOverlay');
  check('添加弹窗再次打开', editOverlay.className.includes('show'));
  mouse('mousedown', document.getElementById('fPlatform'));
  mouse('click', editOverlay);
  check('弹窗内按下、遮罩上松开不关闭', editOverlay.className.includes('show'));
  mouse('mousedown', editOverlay);
  mouse('click', editOverlay);
  check('遮罩上按下并松开能关闭', !editOverlay.className.includes('show'));

  // 确认弹窗同样防误关
  document.querySelector('[data-action="delete"]').click();
  await sleep(30);
  const confirmOverlay = document.getElementById('confirmOverlay');
  check('确认弹窗打开', confirmOverlay.className.includes('show'));
  mouse('mousedown', document.getElementById('confirmText'));
  mouse('click', confirmOverlay);
  check('确认弹窗内按下、遮罩上松开不关闭', confirmOverlay.className.includes('show'));
  mouse('mousedown', confirmOverlay);
  mouse('click', confirmOverlay);
  check('确认弹窗遮罩上按下并松开能关闭', !confirmOverlay.className.includes('show'));

  // 搜索
  const search = document.getElementById('searchInput');
  search.value = 'carol';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(30);
  check('搜索只显示匹配', document.body.textContent.includes('carol') && !document.querySelector('tbody').textContent.includes('alice'));
  check('搜索时收起分组直接展开显示', !sectionCollapsed('Google'));
  check('搜索状态下拖动手柄禁用',
    document.querySelector('.drag-handle').className.includes('disabled'));
  check('搜索状态下分组上移/下移禁用',
    document.querySelector('[data-action="move-group-up"]').disabled &&
    document.querySelector('[data-action="move-group-down"]').disabled);
  const orderBeforeSearchDrag = JSON.stringify(savedGroupOrder);
  const searchHandle = document.querySelector('.drag-handle');
  pointer('pointerdown', searchHandle, 10, 10);
  pointer('pointermove', searchHandle, 10, 200);
  pointer('pointerup', searchHandle, 10, 200);
  await sleep(50);
  check('搜索状态下拖动不改变顺序',
    JSON.stringify(savedGroupOrder) === orderBeforeSearchDrag && !document.querySelector('.drag-ghost'));
  search.value = '';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await sleep(30);
  check('清空搜索后恢复收起状态', sectionCollapsed('Google') && !sectionCollapsed('GitHub'));

  // 重新加载：expandedGroups 里的分组展开，其余默认收起
  const dom2 = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'file:///app/index.html',
    pretendToBeVisual: true,
    beforeParse(window2) {
      const handlers2 = {
        load_data: async () => ({
          accounts: [
            { id: 'x1', platform: 'GitHub', account: 'alice', password: '', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', note: '', createdAt: 1, updatedAt: 1 },
            { id: 'x2', platform: 'Google', account: 'carol', password: '', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', note: '', createdAt: 1, updatedAt: 1 },
          ],
          groupOrder: ['Google', 'GitHub'],
          expandedGroups: ['Google'],
          sortMode: 'alpha',
          dataPath: 'D:\\2FA\\data.json', source: 'portable', recovered: false, corrupted: false,
        }),
        save_data: async () => ({ ok: true, dataPath: 'D:\\2FA\\data.json', source: 'portable' }),
        copy_text: async () => ({ ok: true }),
        export_json: async () => ({ ok: true }),
        import_json: async () => ({ ok: false }),
        app_info: async () => ({ version: '1.0.0', dataPath: 'D:\\2FA\\data.json', source: 'portable' }),
      };
      window2.__TAURI__ = { core: { invoke: (cmd, args) => handlers2[cmd](args || {}) } };
    },
  });
  await sleep(150);
  const doc2 = dom2.window.document;
  check('重新加载后展开状态恢复',
    !doc2.querySelector('.group[data-group="Google"]').className.includes('collapsed') &&
    doc2.querySelector('.group[data-group="GitHub"]').className.includes('collapsed'));
  check('重新加载后字母模式恢复（按字母显示、按钮高亮、手柄禁用）',
    JSON.stringify([...doc2.querySelectorAll('.group-name')].map((e) => e.textContent)) ===
      JSON.stringify(['GitHub', 'Google']) &&
    doc2.getElementById('sortAlphaBtn').className.includes('active') &&
    [...doc2.querySelectorAll('.drag-handle')].every((h) => h.className.includes('disabled')));
  dom2.window.close();

  check('全程无 JS 报错', errors.length === 0);
  if (errors.length) console.log(errors);
  window.close();
  console.log(failures === 0 ? '\n全部通过' : '\n失败 ' + failures + ' 项');
  process.exit(failures === 0 ? 0 : 1);
})();
