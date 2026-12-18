const test = require("node:test");
const assert = require("node:assert/strict");
const { bootService } = require("../helpers/cloud-harness");

test("账号登录匹配平台 UID、微信绑定和上游角色，每次请求重算写入权限", async () => {
  const app = bootService({ openid: "fixture-worker" });
  const savedFetch = global.fetch;
  const oldRequired = process.env.KILN_ACCOUNT_AUTH_REQUIRED;
  const oldEnv = process.env.KILN_AUTH_ENV;
  process.env.KILN_ACCOUNT_AUTH_REQUIRED = "1";
  process.env.KILN_AUTH_ENV = "test-env";
  let revoked = 0;
  global.fetch = async (url, options) => {
    assert.equal(url.hostname, "test-env.api.tcloudbasegateway.com");
    if (url.pathname.endsWith("/signin")) {
      return JSON.parse(options.body).password === "test-fixture"
        ? Response.json({ sub: "uid-worker", access_token: "test-token", expires_in: 900 })
        : Response.json({}, { status: 401 });
    }
    if (url.pathname.endsWith("/signout")) {
      revoked++;
      return Response.json({});
    }
    assert.equal(options.headers.authorization, "Bearer test-token");
    return Response.json({ sub: "uid-worker", status: "ACTIVE" });
  };
  try {
    await app.db.collection("users").doc("fixture-worker").set({ data: {
      role: "worker", active: true, authUid: "uid-worker",
    } });
    const login = (role, password = "test-fixture") => app.service.main({
      action: "accountLogin", payload: { username: "fixture-worker", password, role },
    });
    assert.equal((await login("worker", "wrong")).code, "UNAUTHENTICATED");
    assert.equal((await login("manager")).code, "FORBIDDEN");
    assert.equal(revoked, 1);
    const result = await login("worker");
    assert.equal(result.data.role, "worker");
    assert.equal((await app.call("getAccess")).code, "UNAUTHENTICATED");

    const call = (action) => app.service.main({ action, payload: {}, accessToken: result.data.accessToken });
    assert.equal((await call("getAccess")).data.canWrite, false);
    assert.equal((await call("addOutputRecord")).code, "FORBIDDEN");
    await app.db.collection("users").doc("fixture-worker").update({ data: { active: false } });
    assert.equal((await call("getAccess")).code, "ACCESS_PENDING");
  } finally {
    global.fetch = savedFetch;
    if (oldRequired === undefined) delete process.env.KILN_ACCOUNT_AUTH_REQUIRED;
    else process.env.KILN_ACCOUNT_AUTH_REQUIRED = oldRequired;
    if (oldEnv === undefined) delete process.env.KILN_AUTH_ENV;
    else process.env.KILN_AUTH_ENV = oldEnv;
  }
});
