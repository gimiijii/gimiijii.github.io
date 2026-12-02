#!/usr/bin/env python3
"""Claude 전달함에 파일 넣기.

파일을 사이트의 공개 열쇠(data 브랜치의 data/inbox-key.json)로 암호화해서
data 브랜치의 data/inbox/ 에 넣을 두 파일(<id>.json, <id>.bin)을 만듭니다.
로그인한 주인이 해당 카테고리에서 '받기'를 누르면 지정한 폴더로 옮겨집니다.

사용법:
  send_to_site.py --key inbox-key.json --out <data 브랜치 작업 폴더>/data/inbox \
      --space docs --folder "창체 자료" [--title "제목"] [--into first] 파일...

space: docs, assess, archive, research, games, worksheets, simulations
into first: 새 글을 만들지 않고 그 폴더의 첫 글에 첨부로 붙입니다.
into title: 새 글을 만들지 않고 --title 과 제목이 같은 기존 글에 첨부로 붙입니다. (--folder 를 비우면 모든 폴더에서 찾음)
note: into title 일 때 그 글의 내용 끝에 덧붙일 한 줄.
link: 파일 없이 링크만 보낼 때. --folder 폴더에 --title 제목의 글이 생기고 링크가 연결됩니다.
"""
import argparse, base64, json, mimetypes, os, secrets, sys
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MAX_FILE = 10 * 1024 * 1024


def b64(b):
    return base64.b64encode(b).decode()


def b64url_int(s):
    return int.from_bytes(base64.urlsafe_b64decode(s + "=" * (-len(s) % 4)), "big")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--key", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--space", required=True)
    ap.add_argument("--folder", default="")
    ap.add_argument("--title", default="")
    ap.add_argument("--into", default="", choices=["", "first", "title"])
    ap.add_argument("--note", default="")
    ap.add_argument("--link", default="", help="파일 대신 링크 하나를 글로 보냅니다 (--title 이 글 제목).")
    ap.add_argument("files", nargs="*")
    a = ap.parse_args()

    jwk = json.load(open(a.key, encoding="utf-8"))["pub"]
    pub = rsa.RSAPublicNumbers(b64url_int(jwk["e"]), b64url_int(jwk["n"])).public_key()
    oaep = padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None)
    os.makedirs(a.out, exist_ok=True)

    if a.link:
        if not a.link.lower().startswith(("http://", "https://")):
            sys.exit("링크는 http:// 또는 https:// 로 시작해야 합니다.")
        key, miv = secrets.token_bytes(32), secrets.token_bytes(12)
        meta = {"kind": "link", "space": a.space, "folder": a.folder, "title": a.title, "note": a.note, "url": a.link}
        rec = {
            "v": 1,
            "wk": b64(pub.encrypt(key, oaep)),
            "meta": {"iv": b64(miv), "ct": b64(AESGCM(key).encrypt(miv, json.dumps(meta, ensure_ascii=False).encode(), None))},
        }
        ident = secrets.token_hex(16)
        json.dump(rec, open(os.path.join(a.out, ident + ".json"), "w", encoding="utf-8"))
        print(ident, "link", a.title)

    for path in a.files:
        data = open(path, "rb").read()
        if len(data) > MAX_FILE:
            sys.exit("10MB보다 큰 파일은 보낼 수 없습니다: " + path)
        key, fiv, miv = secrets.token_bytes(32), secrets.token_bytes(12), secrets.token_bytes(12)
        aes = AESGCM(key)
        meta = {
            "space": a.space, "folder": a.folder, "title": a.title, "into": a.into, "note": a.note,
            "name": os.path.basename(path), "size": len(data),
            "type": mimetypes.guess_type(path)[0] or "", "fiv": b64(fiv),
        }
        rec = {
            "v": 1,
            "wk": b64(pub.encrypt(key, oaep)),
            "meta": {"iv": b64(miv), "ct": b64(aes.encrypt(miv, json.dumps(meta, ensure_ascii=False).encode(), None))},
        }
        ident = secrets.token_hex(16)
        open(os.path.join(a.out, ident + ".bin"), "wb").write(aes.encrypt(fiv, data, None))
        json.dump(rec, open(os.path.join(a.out, ident + ".json"), "w", encoding="utf-8"))
        print(ident, meta["name"], len(data))


if __name__ == "__main__":
    main()
