"""查询一名飞书用户所属的部门，使用项目 .env 里的应用凭证。"""

import argparse
import sys
from urllib.parse import quote, urlencode

from feishu_api import feishu_request, tenant_token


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
        token = tenant_token()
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
