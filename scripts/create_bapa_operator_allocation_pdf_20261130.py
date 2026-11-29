from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Table, TableStyle


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "output" / "pdf" / "rozdeleni_baget_2026-11-30.pdf"
OUTPUT.parent.mkdir(parents=True, exist_ok=True)

pdfmetrics.registerFont(TTFont("OLVEND", "/System/Library/Fonts/Supplemental/Arial.ttf"))
pdfmetrics.registerFont(TTFont("OLVEND-Bold", "/System/Library/Fonts/Supplemental/Arial Bold.ttf"))

PAGE_W, PAGE_H = landscape(A4)
NAVY = colors.HexColor("#12243A")
BLUE = colors.HexColor("#1F6FEB")
TEAL = colors.HexColor("#0A8F7A")
RED = colors.HexColor("#E30613")
ORANGE = colors.HexColor("#F28C28")
PALE_BLUE = colors.HexColor("#EAF2FF")
PALE_GREEN = colors.HexColor("#E9F8F3")
PALE_RED = colors.HexColor("#FFF0F1")
TEXT = colors.HexColor("#1E2A35")
MUTED = colors.HexColor("#667382")
LINE = colors.HexColor("#D9E1EA")
WHITE = colors.white

OPERATORS = [
    {
        "name": "Kristýna Dvořáková",
        "total": 81,
        "accent": TEAL,
        "items": [
            ("Kuřecí Strips 224 g", 8, False),
            ("Debrecín 140 g", 18, False),
            ("Hamka 146 g", 10, False),
            ("Mlska 144 g", 16, False),
            ("Pořízek 136 g", 15, False),
            ("Nuget 185 g", 14, False),
        ],
    },
    {
        "name": "Lukáš Urbánek",
        "total": 11,
        "accent": BLUE,
        "items": [
            ("Pořízek 136 g", 4, False),
            ("Mlska 144 g", 3, False),
            ("Hamka 146 g", 4, False),
        ],
    },
    {
        "name": "Michal Punčochář",
        "total": 197,
        "accent": RED,
        "items": [
            ("Kuřecí Strips 224 g", 27, False),
            ("Debrecín 140 g", 47, False),
            ("Hamka 146 g", 11, False),
            ("Mlska 144 g", 40, False),
            ("Pořízek 136 g", 46, False),
            ("Nuget 185 g", 21, False),
            ("Cestovatel 240 g · SPORTISIMO", 5, True),
        ],
    },
]


def round_rect(c, x, y, w, h, radius, fill, stroke=None, width=1):
    c.setLineWidth(width)
    c.setFillColor(fill)
    c.setStrokeColor(stroke or fill)
    c.roundRect(x, y, w, h, radius, fill=1, stroke=1 if stroke else 0)


def draw_operator_card(c, operator, x, y, w, h):
    accent = operator["accent"]
    round_rect(c, x, y, w, h, 4 * mm, WHITE, LINE, 0.8)
    round_rect(c, x, y + h - 27 * mm, w, 27 * mm, 4 * mm, accent)
    c.setFillColor(accent)
    c.rect(x, y + h - 27 * mm, w, 6 * mm, fill=1, stroke=0)

    c.setFillColor(WHITE)
    c.setFont("OLVEND-Bold", 14.5)
    c.drawString(x + 6 * mm, y + h - 11 * mm, operator["name"])
    c.setFont("OLVEND", 8.8)
    c.drawString(x + 6 * mm, y + h - 18.5 * mm, "Ranní nakládka · BLUČINA")

    badge_w = 25 * mm
    round_rect(c, x + w - badge_w - 5 * mm, y + h - 20.5 * mm, badge_w, 12.5 * mm, 3 * mm, WHITE)
    c.setFillColor(accent)
    c.setFont("OLVEND-Bold", 14.5)
    c.drawCentredString(x + w - badge_w / 2 - 5 * mm, y + h - 15.7 * mm, f"{operator['total']} ks")

    table_x = x + 5 * mm
    table_y = y + 19 * mm
    table_w = w - 10 * mm
    table_h = h - 55 * mm
    rows = [["Druh", "Vzít"]]
    special_rows = []
    for name, qty, special in operator["items"]:
        rows.append([name, f"{qty} ks"])
        if special:
            special_rows.append(len(rows) - 1)
    while len(rows) < 8:
        rows.append(["", ""])

    table = Table(
        rows,
        colWidths=[table_w - 22 * mm, 22 * mm],
        rowHeights=[table_h / len(rows)] * len(rows),
    )
    style = [
        ("FONTNAME", (0, 0), (-1, 0), "OLVEND-Bold"),
        ("FONTNAME", (0, 1), (0, -1), "OLVEND"),
        ("FONTNAME", (1, 1), (1, -1), "OLVEND-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 8.2),
        ("FONTSIZE", (0, 1), (0, -1), 9.2),
        ("FONTSIZE", (1, 1), (1, -1), 10),
        ("TEXTCOLOR", (0, 0), (-1, 0), MUTED),
        ("TEXTCOLOR", (0, 1), (-1, -1), TEXT),
        ("ALIGN", (0, 0), (0, -1), "LEFT"),
        ("ALIGN", (1, 0), (1, -1), "RIGHT"),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 3),
        ("RIGHTPADDING", (0, 0), (-1, -1), 3),
        ("LINEBELOW", (0, 0), (-1, -2), 0.5, LINE),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F6F8FA")),
    ]
    for row in special_rows:
        style.extend([
            ("BACKGROUND", (0, row), (-1, row), PALE_RED),
            ("FONTNAME", (0, row), (-1, row), "OLVEND-Bold"),
            ("TEXTCOLOR", (0, row), (-1, row), RED),
        ])
    table.setStyle(TableStyle(style))
    table.wrapOn(c, table_w, table_h)
    table.drawOn(c, table_x, table_y)

    c.setFillColor(MUTED)
    c.setFont("OLVEND", 7.8)
    c.drawString(x + 5 * mm, y + 8.5 * mm, "Přepočítat při převzetí a potvrdit Pokyn dne.")


def build_pdf():
    c = canvas.Canvas(str(OUTPUT), pagesize=landscape(A4))
    c.setTitle("Rozdělení baget pro operátory - 30. 11. 2026")
    c.setAuthor("OLVEND / OLMIKA")
    c.setSubject("Ranní nakládka objednávky BAPA")

    c.setFillColor(colors.HexColor("#F4F7FA"))
    c.rect(0, 0, PAGE_W, PAGE_H, fill=1, stroke=0)

    c.setFillColor(NAVY)
    c.rect(0, PAGE_H - 32 * mm, PAGE_W, 32 * mm, fill=1, stroke=0)
    c.setFillColor(WHITE)
    c.setFont("OLVEND-Bold", 18)
    c.drawString(12 * mm, PAGE_H - 13 * mm, "ROZDĚLENÍ BAGET PRO RANNÍ NAKLÁDKU")
    c.setFont("OLVEND", 9.2)
    c.drawString(12 * mm, PAGE_H - 21.5 * mm, "Pondělí 30. 11. 2026  |  BAPA  |  BLUČINA")

    round_rect(c, PAGE_W - 70 * mm, PAGE_H - 24.5 * mm, 58 * mm, 14 * mm, 4 * mm, colors.HexColor("#FFF3E5"))
    c.setFillColor(ORANGE)
    c.setFont("OLVEND-Bold", 14.5)
    c.drawCentredString(PAGE_W - 41 * mm, PAGE_H - 18.7 * mm, "K NAKLÁDCE 289 ks")

    margin_x = 9 * mm
    gap_x = 5 * mm
    cards_top = PAGE_H - 38 * mm
    cards_bottom = 28 * mm
    card_w = (PAGE_W - 2 * margin_x - 2 * gap_x) / 3
    card_h = cards_top - cards_bottom
    for index, operator in enumerate(OPERATORS):
        draw_operator_card(c, operator, margin_x + index * (card_w + gap_x), cards_bottom, card_w, card_h)

    round_rect(c, 9 * mm, 12.5 * mm, PAGE_W - 18 * mm, 11 * mm, 3 * mm, PALE_GREEN)
    c.setFillColor(TEAL)
    c.setFont("OLVEND-Bold", 8.7)
    c.drawString(14 * mm, 17.2 * mm, "CELÁ DODÁVKA:")
    c.setFillColor(NAVY)
    c.setFont("OLVEND", 8.7)
    c.drawString(43 * mm, 17.2 * mm, "Rozděleno všech 289 ks. Po ranní nakládce nezůstávají z této objednávky v Blučině žádné bagety.")

    round_rect(c, 9 * mm, 2 * mm, PAGE_W - 18 * mm, 8 * mm, 2.5 * mm, PALE_BLUE)
    c.setFillColor(NAVY)
    c.setFont("OLVEND-Bold", 7.8)
    c.drawString(14 * mm, 5.3 * mm, "DŮLEŽITÉ:")
    c.setFont("OLVEND", 7.8)
    c.drawString(34 * mm, 5.3 * mm, "Každý vezme přesně svůj rozpis. Nesrovnalost vyřešte ještě před odjezdem ze skladu.")

    c.save()


if __name__ == "__main__":
    build_pdf()
    print(OUTPUT)
