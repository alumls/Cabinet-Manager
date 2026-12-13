"""查询一名飞书用户所属的部门，使用项目 .env 里的应用凭证。"""

import argparse
import json
import os
import re
import sys
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener


API = "https://open.feishu.cn/open-apis"
ENV_FILE = Path(__file__).resolve().parents[1] / ".env"
CREDENTIAL = re.compile(
    r"\s*(?:export\s+)?(FEISHU_APP_ID|FEISHU_APP_SECRET)\s*=\s*"
    r"(?:\"([^\"]*)\"|'([^']*)'|([^#]*))\s*(?:#.*)?$"
)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = build_opener(NoRedirect())


def credentials():
    keys = ("FEISHU_APP_ID", "FEISHU_APP_SECRET")
    values = {}
    if any(key not in os.environ for key in keys) and ENV_FILE.is_file():
        try:
            for line in ENV_FILE.read_text(encoding="utf-8-sig").splitlines():
                match = CREDENTIAL.fullmatch(line)
                if match:
                    key, double_quoted, single_quoted, unquoted = match.groups()
                    values[key] = double_quoted or single_quoted or (unquoted or "").strip()
        except (OSError, UnicodeError) as exc:
            raise RuntimeError("无法读取项目根目录的 .env") from exc
    app_id, app_secret = (os.environ.get(key, values.get(key)) for key in keys)
    if not app_id or not app_secret:
        raise RuntimeError("请在项目根目录的 .env 或环境变量中设置 FEISHU_APP_ID 和 FEISHU_APP_SECRET")
    return {"app_id": app_id, "app_secret": app_secret}


def feishu_request(path, *, token=None, body=None):
    headers = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        headers["Content-Type"] = "application/json"
    request = Request(API + path, headers=headers, data=json.dumps(body).encode() if body is not None else None)
    try:
        try:
            response = OPENER.open(request, timeout=10)
        except HTTPError as exc:
            response = exc
        with response:
            status = response.code
            raw = response.read()
    except (URLError, OSError) as exc:
        raise RuntimeError("无法连接飞书或请求超时") from exc

    try:
        result = json.loads(raw)
    except (ValueError, UnicodeError):
        result = None
    code = result.get("code") if isinstance(result, dict) else None
    if 200 <= status < 300 and code == 0:
        return result
    if code == 99991672:
        raise RuntimeError("飞书错误码 99991672，请检查应用的通讯录接口权限")
    if type(code) is int and code != 0:
        raise RuntimeError(f"飞书错误码 {code}")
    raise RuntimeError(f"飞书返回异常响应（HTTP {status}）")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("user_id", help="飞书用户 ID，例如登录后显示的 ou_…")
    parser.add_argument("--id-type", choices=("open_id", "user_id", "union_id"),
                        help="ID 类型，默认根据 ou_ 或 on_ 前缀识别，其余按 user_id 查询")
    args = parser.parse_args()
    user_id = args.user_id.strip()
    if not user_id:
        parser.error("请输入飞书用户 ID")
    id_type = args.id_type or {"ou_": "open_id", "on_": "union_id"}.get(user_id[:3], "user_id")
    department_query = "department_id_type=open_department_id"

    try:
        token = feishu_request("/auth/v3/tenant_access_token/internal", body=credentials()).get("tenant_access_token")
        if not token:
            raise RuntimeError("飞书未返回应用凭证")
        user_path = f"/contact/v3/users/{quote(user_id, safe='')}"
        user_query = urlencode({"user_id_type": id_type}) + "&" + department_query
        result = feishu_request(f"{user_path}?{user_query}", token=token)
        ids = result.get("data", {}).get("user", {}).get("department_ids")
        if not isinstance(ids, list) or any(not isinstance(item, str) or not item for item in ids):
            raise RuntimeError("飞书未返回部门列表，请检查应用的用户所属部门读取权限及通讯录可见范围")
    except RuntimeError as exc:
        print(f"查询失败：{exc}", file=sys.stderr)
        return 1

    if not ids:
        print("飞书返回的所属部门列表为空。")
        return 0

    print("部门 ID（open_department_id）\t部门名称")
    for department_id in dict.fromkeys(ids):
        path = f"/contact/v3/departments/{quote(department_id, safe='')}?{department_query}"
        try:
            result = feishu_request(path, token=token)
            department = result.get("data", {}).get("department", {})
            name = department.get("name") or (department.get("i18n_name") or {}).get("zh_cn")
            print(f"{department_id}\t{name or '名称未返回，请检查部门基础信息读取权限'}")
        except RuntimeError as exc:
            print(f"{department_id}\t名称查询失败（{exc}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
