"""templates/*.csv から Google スプレッドシートにインポートできる .xlsx を作る（任意）。

使い方: python3 scripts/build_xlsx.py   （openpyxl が必要: pip install openpyxl）
Google ドライブにアップロード → 「Google スプレッドシートで開く」→「Google スプレッドシートとして保存」。
"""
import csv
import json
import pathlib

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = pathlib.Path(__file__).resolve().parent.parent
T = ROOT / "templates"
ORDER = ["items", "sources", "settings", "errors", "run_log", "cost_log"]
STATUSES = ["未評価", "要確認", "承認待ち", "承認済み", "却下", "投稿済み", "期限切れ", "エラー"]


def main() -> None:
    wb = Workbook()
    wb.remove(wb.active)
    for name in ORDER:
        ws = wb.create_sheet(name)
        with open(T / f"{name}.csv", encoding="utf-8") as f:
            for row in csv.reader(f):
                ws.append([_typed(v) for v in row])
        for cell in ws[1]:
            cell.font = Font(bold=True)
            cell.fill = PatternFill("solid", fgColor="E8F0FE")
        ws.freeze_panes = "A2"
        if name == "items":
            col = [c.value for c in ws[1]].index("status") + 1
            letter = ws.cell(row=1, column=col).column_letter
            dv = DataValidation(type="list", formula1='"' + ",".join(STATUSES) + '"', allow_blank=True)
            dv.add(f"{letter}2:{letter}5000")
            ws.add_data_validation(dv)
    # 承認作業用ビュー（Google スプレッドシート固有の数式のため、数式は SETUP.md の手順で貼り付ける）
    views = json.loads((T / "views.json").read_text(encoding="utf-8"))
    for name, v in views.items():
        ws = wb.create_sheet(name)
        ws.append(v["header"])
        ws["A2"] = "インポート後、templates/views.json の formula をこのセルに貼り付けてください"
        for cell in ws[1]:
            cell.font = Font(bold=True)
    out = T / "savings_bot_template.xlsx"
    wb.save(out)
    print(f"{out.relative_to(ROOT)} を生成しました")


def _typed(v: str):
    try:
        if v.strip() and v.strip().lstrip("-").replace(".", "", 1).isdigit():
            return float(v) if "." in v else int(v)
    except ValueError:
        pass
    return v


if __name__ == "__main__":
    main()
