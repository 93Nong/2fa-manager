'use strict';
/* 从 ui/index.html 抽取 TOTP 核心段，用 RFC 6238 官方测试向量实测。 */
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'ui', 'index.html'), 'utf8');
const start = html.indexOf('// TOTP-CORE-START');
const end = html.indexOf('// TOTP-CORE-END');
if (start < 0 || end < 0) { console.error('找不到 TOTP 核心段'); process.exit(1); }
const core = html.slice(start, end);
const { parseSecretInput, totpAt, base32Decode } = new Function(
  core + '\nreturn { parseSecretInput, totpAt, base32Decode };'
)();

function base32Encode(buf) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

let failures = 0;
function check(name, got, want) {
  const ok = got === want;
  console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + ' => ' + got + (ok ? '' : ' (期望 ' + want + ')'));
  if (!ok) failures++;
}

(async () => {
  // RFC 6238 Appendix B，8 位数字
  const vectors = [
    // [时间(秒), SHA-1, SHA-256, SHA-512]
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];
  const seeds = {
    'SHA-1': '12345678901234567890',
    'SHA-256': '12345678901234567890123456789012',
    'SHA-512': '1234567890123456789012345678901234567890123456789012345678901234',
  };
  const algos = ['SHA-1', 'SHA-256', 'SHA-512'];
  for (const [t, ...expected] of vectors) {
    for (let i = 0; i < 3; i++) {
      const algo = algos[i];
      const secretB32 = base32Encode(Buffer.from(seeds[algo], 'ascii'));
      const parsed = parseSecretInput(
        'otpauth://totp/Test:user@example.com?secret=' + secretB32 +
        '&issuer=Test&digits=8&period=30&algorithm=' + algo.replace('-', '')
      );
      const r = await totpAt(parsed, t * 1000);
      check(algo + ' t=' + t, r.code, expected[i]);
    }
  }

  // Base32 直输 + 默认 6 位：t=59 时 SHA-1 8 位码 94287082，6 位应为 287082
  const p2 = parseSecretInput(base32Encode(Buffer.from(seeds['SHA-1'], 'ascii')));
  check('默认6位 t=59', (await totpAt(p2, 59000)).code, '287082');
  check('otpauth 解析账号', parseSecretInput('otpauth://totp/GitHub:alice?secret=' + base32Encode(Buffer.from(seeds['SHA-1'])) + '&issuer=GitHub').account, 'alice');
  check('otpauth 解析平台', parseSecretInput('otpauth://totp/GitHub:alice?secret=' + base32Encode(Buffer.from(seeds['SHA-1'])) + '&issuer=GitHub').platform, 'GitHub');

  // 无效密钥应抛中文错误
  for (const bad of ['', '!!!', 'otpauth://hotp/x?secret=ABC', 'otpauth://totp/x']) {
    let threw = false;
    try { parseSecretInput(bad); } catch (_) { threw = true; }
    check('无效输入抛错 ' + JSON.stringify(bad), String(threw), 'true');
  }
  // base32Decode 空格/连字符容忍
  check('base32 容忍空格', Buffer.from(base32Decode('GEZD GNBV-GY3T QOJQ')).toString('ascii'), '1234567890');

  console.log(failures === 0 ? '\n全部通过' : '\n失败 ' + failures + ' 项');
  process.exit(failures === 0 ? 0 : 1);
})();
