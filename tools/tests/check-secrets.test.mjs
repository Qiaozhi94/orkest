import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { scanRepository, scanText } from "../check-secrets.mjs";

test("干净源码零命中", () => {
  const text = "export const host = 'dev-host'\nexport const home = '/home/tester/orkest'\n";
  assert.deepEqual(scanText("packages/demo/src/index.ts", text, { mode: "public" }), []);
});

test("命中真实密钥形态（sk / ghp / private key）", () => {
  const sk = "sk-" + "live_AbCdEfGhIjKlMnOpQrStUvWxYz1234";
  const ghp = "ghp_" + "AbCdEfGhIjKlMnOpQrStUvWxYz123456";
  const pem = "-----BEGIN " + "OPENSSH PRIVATE KEY-----";
  const hits = scanText("a.ts", `${sk}\n${ghp}\n${pem}\n`, { mode: "secrets-only" });
  assert.deepEqual(hits.map((h) => h.rule), [
    "secret-api-key",
    "secret-gh-token",
    "secret-private-key",
  ]);
});

test("显式假测试凭据放行", () => {
  const fake = "const TOKEN = 'sk-" + "ant-oat01-SECRET-TOKEN-VALUE'";
  assert.deepEqual(scanText("tests/fake.test.ts", fake, { mode: "public" }), []);
});

test("public 模式拦截个人路径、私有机群名、Tailscale 域名与个人邮箱", () => {
  const lines = [
    "path = '/home/" + "georg/projects/orkest'",
    "host = '" + "qiaozhi" + "-gp'",
    "ts = 'box.tail" + "d80484.ts.net'",
    "ip = '10." + "31.1.2'",
    "mail = 'qiaozhi" + "_li@126.com'",
  ].join("\n");
  const hits = scanText("packages/a/test.ts", lines, { mode: "public" });
  assert.deepEqual(hits.map((h) => h.rule), [
    "private-home-path",
    "private-host",
    "private-tailnet",
    "private-lan-ip",
    "private-email",
  ]);
  // secrets-only 模式允许私有研发文档里的路径/主机名
  assert.deepEqual(scanText("docs/bugs/b.md", lines, { mode: "secrets-only" }), []);
});

test("public 模式拦截公开仓 workflow 使用 self-hosted runner", () => {
  const yml = "jobs:\n  verify:\n    runs-on: [self-hosted, linux, x64]\n";
  const hits = scanText(".github/workflows/ci.yml", yml, { mode: "public" });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].rule, "public-self-hosted-runner");
});

test("public 模式拦截禁止公开的私有目录", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orkest-secrets-test-"));
  try {
    fs.mkdirSync(path.join(dir, "conversations"));
    fs.writeFileSync(path.join(dir, "README.md"), "# ok\n");
    const hits = scanRepository(dir, { mode: "public" });
    assert.equal(hits.some((h) => h.rule === "forbidden-public-path" && h.file === "conversations"), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
