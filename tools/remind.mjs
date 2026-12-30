// 업무 일지 알림 보내기 (.github/workflows/remind.yml 에서 실행)
// data/push/public.json : 공개 열쇠. data/push/sub-*.json : 폰마다 하나, 이 작업만 풀 수 있게 잠겨 있습니다.
import { webcrypto as wc, createHash } from "node:crypto";
const S = wc.subtle, enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (s) => new Uint8Array(Buffer.from(s, "base64"));
const url64 = (b) => Buffer.from(b).toString("base64url");
const EC = { name: "ECDH", namedCurve: "P-256" };
const API = (process.env.API_URL || "https://api.github.com") + "/repos/" + process.env.REPO + "/contents/data/push";
const LATE = 3 * 60;                       // 정한 시간에서 3시간이 넘게 지났으면 그날은 보내지 않습니다
const now = process.env.NOW ? new Date(process.env.NOW) : new Date();

async function gh(path, opts = {}) {
  const r = await fetch(API + path, { ...opts, headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + process.env.GITHUB_TOKEN, "Content-Type": "application/json" } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("github " + r.status);
  return r.json();
}
const read = async (name) => { const f = await gh("/" + name + "?ref=data"); return f && { sha: f.sha, data: JSON.parse(dec.decode(b64(f.content))) }; };

async function open(box, priv) {
  const pub = await S.importKey("raw", b64(box.e), EC, false, []);
  const bits = await S.deriveBits({ name: "ECDH", public: pub }, priv, 256);
  const key = await S.importKey("raw", await S.digest("SHA-256", bits), "AES-GCM", false, ["decrypt"]);
  return JSON.parse(dec.decode(await S.decrypt({ name: "AES-GCM", iv: b64(box.iv) }, key, b64(box.ct))));
}
async function hkdf(salt, ikm, info, len) {
  const k = await S.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await S.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}
const join = (...a) => new Uint8Array(Buffer.concat(a.map((x) => Buffer.from(x))));
// 웹 푸시 본문 암호화 (RFC 8291, aes128gcm)
export async function seal(text, p256dh, auth) {
  const their = new Uint8Array(Buffer.from(p256dh, "base64url")), secret = new Uint8Array(Buffer.from(auth, "base64url"));
  const pair = await S.generateKey(EC, true, ["deriveBits"]);
  const mine = new Uint8Array(await S.exportKey("raw", pair.publicKey));
  const shared = new Uint8Array(await S.deriveBits({ name: "ECDH", public: await S.importKey("raw", their, EC, false, []) }, pair.privateKey, 256));
  const ikm = await hkdf(secret, shared, join(enc.encode("WebPush: info\0"), their, mine), 32);
  const salt = wc.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const ct = new Uint8Array(await S.encrypt({ name: "AES-GCM", iv: nonce }, await S.importKey("raw", cek, "AES-GCM", false, ["encrypt"]), join(enc.encode(text), [2])));
  return join(salt, [0, 0, 16, 0], [mine.length], mine, ct);
}
async function jwt(aud, v) {
  const key = await S.importKey("jwk", v, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const body = url64(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))) + "." +
    url64(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "https://" + process.env.REPO.split("/")[1] })));
  return body + "." + url64(new Uint8Array(await S.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(body))));
}

async function main() {
  if (!process.env.PUSH_KEY) { console.log("PUSH_KEY 가 아직 없습니다. 할 일 없음."); return; }
  const secret = JSON.parse(dec.decode(b64(process.env.PUSH_KEY.trim())));
  const pick = ({ kty, crv, x, y, d }) => ({ kty, crv, x, y, d });
  const priv = await S.importKey("jwk", pick(secret.b), EC, false, ["deriveBits"]);
  const vapidPub = url64(join([4], Buffer.from(secret.v.x, "base64url"), Buffer.from(secret.v.y, "base64url")));
  const st = (await read("state.json")) || { sha: null, data: {} };
  const state = st.data, before = JSON.stringify(state);
  if (state.ready !== vapidPub) { state.ready = vapidPub; state.sent = {}; }      // 화면에 '연결됨'을 알려 줍니다
  const kst = new Date(now.getTime() + 9 * 3600e3), date = kst.toISOString().slice(0, 10), minute = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  for (const f of (await gh("?ref=data")) || []) {
    if (!/^sub-[0-9a-f]+\.json$/.test(f.name)) continue;
    const id = f.name.slice(4, 12);
    let s;
    try { s = await open((await read(f.name)).data, priv); } catch (e) { console.log(id, "열 수 없음"); continue; }
    const [h, m] = s.time.split(":").map(Number), slot = date + " " + s.time, at = Date.parse(date + "T" + s.time + ":00+09:00");
    const late = minute - (h * 60 + m);
    if (late < 0 || late > LATE || at < s.since || (state.sent[id] || {}).slot === slot) continue;
    let code = 0;
    try {
      const u = new URL(s.sub.endpoint);
      const r = await fetch(u, { method: "POST", body: await seal('{"t":"todo"}', s.sub.keys.p256dh, s.sub.keys.auth), headers: {
        Authorization: "vapid t=" + (await jwt(u.origin, pick(secret.v))) + ", k=" + vapidPub,
        "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "10800", Urgency: "high" } });
      code = r.status;
    } catch (e) { code = -1; }
    console.log(id, "보냄", code);
    // 서버 쪽 잠깐 오류면 다음 차례에 다시 보냅니다
    if (code === -1 || code === 429 || code >= 500) continue;
    state.sent[id] = { slot, code };
  }
  if (JSON.stringify(state) === before) return;
  const body = { message: "Update reminder state", branch: "data", content: Buffer.from(JSON.stringify(state)).toString("base64") };
  if (st.sha) body.sha = st.sha;
  await gh("/state.json", { method: "PUT", body: JSON.stringify(body) });
}
if (process.argv[1] && process.argv[1].endsWith("remind.mjs")) await main();
