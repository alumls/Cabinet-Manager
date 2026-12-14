"""将指定飞书部门的直属成员导出为 roster.json 所用的 JSON 数组。"""

import argparse
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlencode

from feishu_api import feishu_request, tenant_token


def department_roster(department_id, token):
    query = {
        "department_id": department_id,
        "department_id_type": "open_department_id" if department_id.startswith("od-") else "department_id",
        "user_id_type": "open_id",
        "page_size": 50,
    }
    members = {}
    seen_tokens = set()
    while True:
        result = feishu_request(f"/contact/v3/users/find_by_department?{urlencode(query)}", token=token)
        data = result.get("data")
        if not isinstance(data, dict) or type(data.get("has_more")) is not bool:
            raise RuntimeError("飞书未返回有效的部门成员分页信息")
        users = data.get("items", [])
        if not isinstance(users, list):
            raise RuntimeError("飞书未返回有效的部门成员列表")

        for user in users:
            if not isinstance(user, dict):
                raise RuntimeError("飞书返回了无效的成员记录")
            name, open_id = user.get("name"), user.get("open_id")
            if not isinstance(name, str) or not name.strip():
                raise RuntimeError("飞书未返回成员姓名，请检查 contact:user.base:readonly 权限")
            if not isinstance(open_id, str) or not re.fullmatch(r"ou_[a-zA-Z0-9_-]+", open_id):
                raise RuntimeError("飞书未返回有效的成员 Open ID")
            members[open_id] = {
                "name": name.strip(), "openId": open_id, "role": "write",
                "source": "feishu", "registeredOnLogin": True,
            }

        if not data["has_more"]:
            return list(members.values())
        next_token = data.get("page_token")
        if not isinstance(next_token, str) or not next_token or next_token in seen_tokens:
            raise RuntimeError("飞书未返回有效的下一页标记")
        seen_tokens.add(next_token)
        query["page_token"] = next_token


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("department_id", help="飞书部门 ID，支持 od- 开头的 Open Department ID")
    parser.add_argument("-o", "--output", type=Path, help="写入新的 UTF-8 JSON 文件，默认输出到终端")
    args = parser.parse_args()
    department_id = args.department_id.strip()
    if not department_id:
        parser.error("请输入飞书部门 ID")

    try:
        members = department_roster(department_id, tenant_token())
        output = json.dumps(members, ensure_ascii=False, indent=2) + "\n"
        if args.output:
            with args.output.open("x", encoding="utf-8", newline="\n") as file:
                file.write(output)
        else:
            sys.stdout.reconfigure(encoding="utf-8")
            sys.stdout.write(output)
    except FileExistsError:
        print(f"导出失败：{args.output} 已存在，请指定新的输出文件名。", file=sys.stderr)
        return 1
    except (RuntimeError, OSError) as exc:
        print(f"导出失败：{exc}", file=sys.stderr)
        return 1
    if not members:
        print("飞书未返回直属成员，请核对部门 ID 和应用的通讯录数据范围。", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
