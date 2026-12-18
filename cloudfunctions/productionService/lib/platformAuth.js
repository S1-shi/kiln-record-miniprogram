const { BusinessError } = require("../shared/domainRules");

const loginFailed = () => new BusinessError("账号或密码不正确", "UNAUTHENTICATED");
const expired = () => new BusinessError("登录已失效，请重新登录", "UNAUTHENTICATED");
const unavailable = () => new BusinessError("认证服务暂不可用，请稍后重试", "AUTH_UNAVAILABLE");
const tokenValid = (value) => typeof value === "string" && /^[\x21-\x7e]{1,8192}$/.test(value);

async function request(env, path, options, invalid) {
  if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(env || "")) throw unavailable();
  const url = new URL(`https://${env}.api.tcloudbasegateway.com/auth/v1/${path}`);
  if (process.env.KILN_AUTH_CLIENT_ID) url.searchParams.set("client_id", process.env.KILN_AUTH_CLIENT_ID);

  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(8000), redirect: "error" });
  } catch {
    throw unavailable();
  }
  if ([400, 401, 403].includes(response.status)) throw invalid();
  if (!response.ok) throw unavailable();
  if (path === "user/signout") return;
  try {
    return await response.json();
  } catch {
    throw unavailable();
  }
}

async function signIn(env, username, password) {
  if (typeof username !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:+@ -]{1,47}$/.test(username) ||
      typeof password !== "string" || !password || password.length > 128) throw loginFailed();
  const result = await request(env, "signin", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  }, loginFailed);
  if (typeof result?.sub !== "string" || !result.sub || !tokenValid(result.access_token) ||
      !Number.isSafeInteger(result.expires_in) || result.expires_in <= 0) throw unavailable();
  return { uid: result.sub, accessToken: result.access_token, expiresAt: Date.now() + result.expires_in * 1000 };
}

async function verify(env, token) {
  if (!tokenValid(token)) throw expired();
  const profile = await request(env, "user/me", {
    headers: { authorization: `Bearer ${token}` },
  }, expired);
  if (typeof profile?.sub !== "string" || !profile.sub || profile.status !== "ACTIVE") throw expired();
  return profile.sub;
}

async function signOut(env, token) {
  if (!tokenValid(token)) return;
  await request(env, "user/signout", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: "{}",
  }, expired);
}

module.exports = { signIn, verify, signOut };
