"""Read a bounded window without running spreadsheet formulas or updating links."""
import csv
import itertools
import json
from pathlib import Path
import sys
import zipfile


def preview(source, index):
    if source.stat().st_size > 32 * 1024 * 1024:
        raise ValueError("File too large")
    limit, width = 500, 64
    if source.suffix.lower() == '.xlsx':
        from openpyxl import load_workbook
        with zipfile.ZipFile(source) as package:
            if sum(item.file_size for item in package.infolist()) > 64 * 1024 * 1024:
                raise ValueError("Workbook too large")
        book = load_workbook(source, read_only=True, data_only=False, keep_links=False)
        try:
            names = [sheet.title for sheet in book.worksheets]
            sheet = book.worksheets[index]
            cut = (sheet.max_column or 0) > width or (sheet.max_row or 0) > limit
            rows = list(sheet.iter_rows(max_col=min(width, sheet.max_column or width),
                                        max_row=min(limit, sheet.max_row or limit), values_only=True))
        finally:
            book.close()
    else:
        names = [source.stem]
        with source.open(encoding='utf-8-sig', newline='') as handle:
            reader = csv.reader(handle, delimiter='\t' if source.suffix.lower() == '.tsv' else ',')
            rows = list(itertools.islice(reader, limit + 1))
        cut = len(rows) > limit or any(len(row) > width for row in rows)
    bounded = []
    remaining = 500_000
    for row in rows[:limit]:
        cells = ['' if cell is None else str(cell) for cell in row[:width]]
        if any(len(cell) > 512 for cell in cells):
            cut = True
        cells = [cell if len(cell) <= 512 else cell[:511] + '…' for cell in cells]
        remaining -= sum(map(len, cells))
        if remaining < 0:
            cut = True
            break
        bounded.append(cells)
    return dict(sheets=names, rows=bounded, truncated=cut)


if __name__ == '__main__':
    print(json.dumps(preview(Path(sys.argv[1]), int(sys.argv[2])), ensure_ascii=False))
