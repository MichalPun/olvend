from pathlib import Path

from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4
from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_LEFT, TA_CENTER
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.platypus import Paragraph


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "output/pdf/OLMIKA_rocni_bulletin_2026_a_plan_2027.pdf"
ICON = ROOT / "icons/icon-192.png"
PHOTO = ROOT / "assets/operator-bulletin/rhea-caffe-europa-touch-pro-2027.jpeg"
CUP_PHOTOS = [
    ROOT / "assets/operator-bulletin/cups/olmika-cup-180-front.jpeg",
    ROOT / "assets/operator-bulletin/cups/olmika-cup-180-logo.jpeg",
    ROOT / "assets/operator-bulletin/cups/olmika-cup-180-recycling.jpeg",
]
CLOTHING = ROOT / "assets/operator-bulletin/olmika-operator-clothing-concept-2027.png"
RHFS1 = ROOT / "assets/machine-overview/models/rheavendors-rhfs1-touch.jpg"
PARTNER_LOGOS = [
    ROOT / "assets/machine-overview/partner-vitar.png",
    ROOT / "assets/machine-overview/partners/osram.jpg",
    ROOT / "assets/machine-overview/partner-hanak.png",
    ROOT / "assets/machine-overview/partners/panep.png",
    ROOT / "assets/machine-overview/partners/kanak.png",
]
FONT = ROOT / "assets/fonts/Aptos-Narrow.ttf"
FONT_BOLD = ROOT / "assets/fonts/Aptos-Narrow-Bold.ttf"

pdfmetrics.registerFont(TTFont("Aptos", str(FONT)))
pdfmetrics.registerFont(TTFont("Aptos-Bold", str(FONT_BOLD)))

W, H = A4
M = 36

RED = HexColor("#E30613")
RED_PALE = HexColor("#FFF0F1")
INK = HexColor("#171C26")
SLATE = HexColor("#596376")
MUTED = HexColor("#7A8497")
LINE = HexColor("#DDE1E8")
BG = HexColor("#F6F7F9")
WHITE = HexColor("#FFFFFF")
COFFEE = HexColor("#875531")


def style(name, size, leading=None, color=INK, font="Aptos", align=TA_LEFT):
    return ParagraphStyle(
        name=name,
        fontName=font,
        fontSize=size,
        leading=leading or size * 1.2,
        textColor=color,
        alignment=align,
        spaceBefore=0,
        spaceAfter=0,
    )


S = {
    "eyebrow": style("eyebrow", 8.5, 10, RED, "Aptos-Bold"),
    "title": style("title", 31, 32, INK, "Aptos-Bold"),
    "lead": style("lead", 12, 16, SLATE),
    "h2": style("h2", 17, 19, INK, "Aptos-Bold"),
    "h3": style("h3", 12.5, 14, INK, "Aptos-Bold"),
    "body": style("body", 10.4, 14.2, SLATE),
    "small": style("small", 8.5, 11, MUTED),
    "tiny": style("tiny", 7.5, 9, MUTED),
    "white_h": style("white_h", 16, 18, WHITE, "Aptos-Bold"),
    "white_body": style("white_body", 9.6, 13, WHITE),
}


def para(c, text, st, x, top, width, max_height=300):
    p = Paragraph(text, st)
    _, ph = p.wrap(width, max_height)
    p.drawOn(c, x, top - ph)
    return ph


def rounded(c, x, y, w, h, fill=WHITE, stroke=None, radius=13, width=1):
    c.setLineWidth(width)
    c.setFillColor(fill)
    c.setStrokeColor(stroke or fill)
    c.roundRect(x, y, w, h, radius, fill=1, stroke=1 if stroke else 0)


def page_base(c, page):
    c.setFillColor(BG)
    c.rect(0, 0, W, H, fill=1, stroke=0)
    c.drawImage(ImageReader(str(ICON)), M, H - 61, 39, 39, preserveAspectRatio=True, mask="auto")
    c.setFillColor(INK)
    c.setFont("Aptos-Bold", 22)
    c.drawString(M + 49, H - 48, "OLMIKA")
    c.setStrokeColor(INK)
    c.setLineWidth(1.4)
    c.line(M + 49, H - 54, M + 137, H - 54)
    c.setFillColor(MUTED)
    c.setFont("Aptos-Bold", 8)
    c.drawRightString(W - M, H - 39, "BULLETIN  |  PROSINEC 2026")
    c.setStrokeColor(LINE)
    c.setLineWidth(0.8)
    c.line(M, H - 70, W - M, H - 70)
    c.setFillColor(MUTED)
    c.setFont("Aptos", 7.5)
    c.drawString(M, 18, "OLMIKA s.r.o.  |  LIDÉ · KVALITA · RŮST")
    c.drawRightString(W - M, 18, f"{page}/8")


def project(c, x, y, w, number, title, detail):
    c.setStrokeColor(LINE)
    c.setLineWidth(1)
    c.line(x, y + 74, x + w, y + 74)
    c.setFillColor(RED)
    c.setFont("Aptos-Bold", 9)
    c.drawString(x, y + 55, number)
    para(c, title, S["h3"], x, y + 42, w, 20)
    para(c, detail, S["small"], x, y + 20, w, 26)


def year_stat(c, x, y, w, value, label, detail, color=RED):
    rounded(c, x, y, w, 96, WHITE, LINE, 12)
    para(c, value, style(f"year_stat_{x}", 25, 27, color, "Aptos-Bold"), x + 13, y + 77, w - 26, 31)
    para(c, label, style(f"year_label_{x}", 10.5, 12, INK, "Aptos-Bold"), x + 13, y + 43, w - 26, 25)
    para(c, detail, S["tiny"], x + 13, y + 20, w - 26, 20)


def review_item(c, x, y, w, number, title, detail, tone=RED, photo=None):
    rounded(c, x, y, w, 112, WHITE, LINE, 12)
    rounded(c, x + 13, y + 69, 28, 28, tone, radius=8)
    c.setFillColor(WHITE)
    c.setFont("Aptos-Bold", 9)
    c.drawCentredString(x + 27, y + 79, number)
    text_w = w - 66 if photo is None else w - 122
    para(c, title, S["h3"], x + 50, y + 91, text_w, 25)
    para(c, detail, S["small"], x + 13, y + 52, w - 26 if photo is None else w - 86, 45)
    if photo is not None:
        c.drawImage(ImageReader(str(photo)), x + w - 69, y + 13, 55, 82,
                    preserveAspectRatio=True, mask="auto", anchor="c")


def page_one(c):
    page_base(c, 1)
    para(c, "UZAVÍRÁME ROK 2026", S["eyebrow"], M, H - 104, W - 2*M, 14)
    para(c, "Vyrostli jsme. Naučili jsme se. A víme, co musí být v roce 2027 lepší.",
         style("year_title", 29, 30, INK, "Aptos-Bold"), M, H - 122, W - 2*M, 72)
    para(c,
         "Rok 2026 přinesl rozšíření sítě, vyšší prodeje a každodenní provoz v OLVENDu. Současně naplno ukázal, že další růst stojí na správných lidech, spolehlivých dodavatelských vztazích a stejné kvalitě služby na každém místě.",
         S["lead"], M, H - 190, W - 2*M, 55)

    gap = 10
    sw = (W - 2*M - 3*gap) / 4
    year_stat(c, M, 489, sw, "+39 %", "tržby v telemetrii", "červenec → listopad")
    year_stat(c, M + sw + gap, 489, sw, "+40 %", "prodané kusy", "35 tis. → 49 tis.", HexColor("#15925C"))
    year_stat(c, M + 2*(sw + gap), 489, sw, "+28 %", "sledované automaty", "58 → 74", COFFEE)
    year_stat(c, M + 3*(sw + gap), 489, sw, "17", "lokalit s prvním umístěním", "30 strojových umístění", HexColor("#3C6DB5"))

    rounded(c, M, 244, W - 2*M, 216, INK, radius=16)
    para(c, "TRŽBY ZACHYCENÉ TELEMETRIÍ", style("chart_e", 8.5, 10, RED, "Aptos-Bold"), M + 20, 438, 245, 14)
    para(c, "554 → 767 tis. Kč", style("chart_h", 22, 24, WHITE, "Aptos-Bold"), M + 20, 414, 230, 28)
    values = [554, 563, 655, 726, 767]
    months = ["ČVC", "SRP", "ZÁŘ", "ŘÍJ", "LIS"]
    chart_x = M + 278
    chart_y = 278
    chart_h = 130
    bar_w = 31
    bar_gap = 14
    max_value = max(values)
    for i, (value, month) in enumerate(zip(values, months)):
        x = chart_x + i * (bar_w + bar_gap)
        h = chart_h * value / max_value
        c.setFillColor(RED if i == len(values) - 1 else HexColor("#4C5565"))
        c.roundRect(x, chart_y, bar_w, h, 5, fill=1, stroke=0)
        c.setFillColor(WHITE)
        c.setFont("Aptos-Bold", 7.5)
        c.drawCentredString(x + bar_w / 2, chart_y + h + 8, str(value))
        c.setFillColor(HexColor("#B3BAC7"))
        c.setFont("Aptos-Bold", 7)
        c.drawCentredString(x + bar_w / 2, chart_y - 15, month)
    para(c,
         "Srovnání vychází z období, pro které má OLVEND souvislá telemetrická data. Nejde o účetní obrat celé firmy; růst zahrnuje i rozšíření počtu sledovaných automatů.",
         style("chart_note", 8.2, 10.5, HexColor("#C9CFD9")), M + 20, 362, 232, 60)

    rounded(c, M, 76, W - 2*M, 140, WHITE, LINE, 13)
    para(c, "MÍSTA, KTERÁ FORMOVALA ROK 2026", style("logos_e", 8.5, 10, RED, "Aptos-Bold"), M + 17, 194, W - 2*M - 34, 14)
    logo_w = (W - 2*M - 34 - 4*12) / 5
    for i, logo in enumerate(PARTNER_LOGOS):
        x = M + 17 + i * (logo_w + 12)
        c.drawImage(ImageReader(str(logo)), x, 101, logo_w, 70,
                    preserveAspectRatio=True, mask="auto", anchor="c")
    para(c, "Výběr partnerů a instalací: Vitar, OSRAM, HANÁK, PANEP a Karel Kaňák.",
         style("logos_note", 7.7, 9.5, MUTED, "Aptos", TA_CENTER), M + 25, 95, W - 2*M - 50, 16)
    c.showPage()


def page_two_review(c):
    page_base(c, 2)
    para(c, "ROK 2026 BEZ PŘIKRÁŠLOVÁNÍ", S["eyebrow"], M, H - 104, W - 2*M, 14)
    para(c, "Co se povedlo. A co si musíme přiznat.", S["title"], M, H - 122, W - 2*M, 70)
    para(c,
         "Máme na čem stavět, ale některé problémy už nelze řešit provizorně. Rok 2027 musí přinést nejen další automaty, ale hlavně stabilnější tým, lepší sortimentní řízení a kvalitní službu bez výjimek.",
         S["lead"], M, H - 190, W - 2*M, 48)

    para(c, "Co se povedlo", S["h2"], M, 595, W - 2*M, 28)
    gap = 11
    cw = (W - 2*M - 2*gap) / 3
    review_item(c, M, 467, cw, "01", "OLVEND v provozu", "Trasy, sklad, telemetrie, servis a plánování jsou konečně propojené v jednom systému.", HexColor("#15925C"))
    review_item(c, M + cw + gap, 467, cw, "02", "Rozšíření a modernizace", "17 lokalit s prvním umístěním a 30 strojových umístění v evidenci roku 2026.", HexColor("#15925C"))
    review_item(c, M + 2*(cw + gap), 467, cw, "03", "Kristýna se osvědčila", "Je pozitivním příkladem spolehlivého partnera a práce, na které chceme stavět.", HexColor("#15925C"))

    para(c, "Co musíme změnit", S["h2"], M, 438, W - 2*M, 28)
    iw = (W - 2*M - gap) / 2
    review_item(c, M, 304, iw, "01", "Lidské zdroje", "Nedařilo se nám vždy najít ideální partnery. Výběr, zaučení a jasná odpovědnost musí být důslednější.")
    review_item(c, M + iw + gap, 304, iw, "02", "Dodavatelské vazby", "Přechod od jednoho velkoobchodu k přímým odběrům mění plánogramy a přináší vysoké jednorázové náklady.")
    review_item(c, M, 181, iw, "03", "Rheavendors rhFS1", "Uvedení těchto automatů nepřineslo očekávané prodeje. Musíme upravit koncept, nabídku nebo jejich umístění.", photo=RHFS1)
    review_item(c, M + iw + gap, 181, iw, "04", "Kvalita služby", "Na některých místech naše práce není dostatečná a hrozí výpověď. V roce 2027 se to musí výrazně zlepšit.")

    rounded(c, M, 76, W - 2*M, 78, RED_PALE, HexColor("#F6B8BE"), 12)
    para(c, "Hlavní závěr roku 2026", S["h3"], M + 17, 133, 190, 22)
    para(c,
         "Růst sítě nestačí. Hodnotu vytváří až pravidelně odvedená práce, spokojený zákazník a automat, který je čistý, funkční a správně naplněný.",
         style("closing_note", 10, 13.5, SLATE, "Aptos-Bold"), M + 212, 139, W - M - (M + 229), 48)
    c.showPage()


def page_three_projects(c):
    page_base(c, 3)
    para(c, "PLÁN OLMIKA PRO ROK 2027", S["eyebrow"], M, H - 104, W - 2*M, 14)
    para(c, "Minimálně 16 nových automatů. Přibližně 10 výměn za nové.",
         style("growth_title", 29, 30, INK, "Aptos-Bold"), M, H - 122, W - 2*M, 72)
    para(c,
         "V roce 2027 spojíme růst s modernizací technologií a stabilní kvalitou. Minimum 16 nových automatů vychází z dnes rozjednaných projektů.",
         S["lead"], M, H - 190, W - 2*M, 55)

    left_w = 294
    gap = 18
    right_x = M + left_w + gap
    right_w = W - M - right_x

    rounded(c, M, 513, left_w, 104, INK, radius=15)
    para(c, "2027 V ČÍSLECH", style("numbers_e", 8.5, 10, RED, "Aptos-Bold"), M + 18, 597, left_w - 36, 14)
    para(c, "16+", style("new_count", 29, 30, WHITE, "Aptos-Bold"), M + 18, 573, 65, 34)
    para(c, "nových automatů", S["white_body"], M + 18, 541, 112, 22)
    c.setStrokeColor(HexColor("#414856"))
    c.line(M + 142, 529, M + 142, 596)
    para(c, "≈ 10", style("replace_count", 29, 30, WHITE, "Aptos-Bold"), M + 160, 573, 82, 34)
    para(c, "výměn za nové", S["white_body"], M + 160, 541, 110, 22)

    para(c, "Rozjednané instalace", S["h2"], M, 486, left_w, 28)
    project(c, M, 378, left_w, "01", "Nemocnice Opava · 11", "Největší plánované rozšíření roku 2027.")
    project(c, M, 286, left_w, "02", "Frýdecká skládka · 2", "Dva nové automaty v Moravskoslezském kraji.")
    project(c, M, 194, left_w, "03", "Městský úřad Hodonín · 1", "Nová instalace ve spolupráci s městem Hodonín.")
    project(c, M, 102, left_w, "04", "Luhačovice · 2", "Dva automaty ve dvou léčebných domech.")

    rounded(c, right_x, 202, right_w, 415, WHITE, LINE, 15)
    c.drawImage(ImageReader(str(PHOTO)), right_x + 14, 355, right_w - 28, 240,
                preserveAspectRatio=True, mask="auto", anchor="c")
    para(c, "Rhea Caffè Europa Touch Pro", S["h3"], right_x + 15, 338, right_w - 30, 34)
    para(c,
         "Tento model bude v roce 2027 nasazován při nových instalacích i při plánovaných obměnách stávajících automatů.",
         S["small"], right_x + 15, 300, right_w - 30, 54)
    rounded(c, right_x + 14, 221, right_w - 28, 52, RED_PALE, HexColor("#F6B8BE"), 10)
    para(c, "Teplárny Přerov", S["h3"], right_x + 27, 259, right_w - 54, 18)
    para(c, "Další připravovaný projekt nad rámec minima 16 automatů.", S["tiny"], right_x + 27, 240, right_w - 54, 22)

    para(c,
         "Sportisimo a další výměny zvyšují technologickou úroveň sítě, nikoli počet lokalit. Proto je sledujeme odděleně od nových instalací.",
         style("replacement_note", 8.4, 10.5, SLATE, "Aptos", TA_CENTER), M + 26, 83, W - 2*M - 52, 34)
    c.showPage()


def page_four_cups(c):
    page_base(c, 4)
    para(c, "NOVÝ VZHLED OLMIKA", S["eyebrow"], M, H - 104, W - 2*M, 14)
    para(c, "Firemní kelímky budou součástí každého zážitku z kávy.",
         style("cups_title", 29, 30, INK, "Aptos-Bold"), M, H - 122, W - 2*M, 72)
    para(c,
         "Nový potisk sjednocuje vzhled našich kávových automatů a posiluje značku OLMIKA přímo v rukou zákazníka. První fázi spouštíme s kelímky 180 ml.",
         S["lead"], M, H - 190, W - 2*M, 48)

    gap = 12
    card_w = (W - 2*M - 2*gap) / 3
    captions = ["Hlavní motiv", "Logo OLMIKA", "Materiálové označení"]
    for i, photo in enumerate(CUP_PHOTOS):
        x = M + i * (card_w + gap)
        rounded(c, x, 323, card_w, 292, WHITE, LINE, 13)
        c.drawImage(ImageReader(str(photo)), x + 12, 365, card_w - 24, 226,
                    preserveAspectRatio=True, mask="auto", anchor="c")
        para(c, captions[i], S["h3"], x + 14, 351, card_w - 28, 22)
        para(c, "180 ml · firemní potisk", S["tiny"], x + 14, 330, card_w - 28, 16)

    rounded(c, M, 170, W - 2*M, 121, INK, radius=16)
    para(c, "ZAVÁDĚNÍ", style("cups_timeline_e", 8.5, 10, RED, "Aptos-Bold"), M + 20, 269, 120, 14)
    para(c, "180 ml", style("cup_180", 27, 29, WHITE, "Aptos-Bold"), M + 20, 242, 120, 34)
    para(c, "první fáze · start", S["white_body"], M + 20, 207, 135, 20)
    c.setStrokeColor(HexColor("#414856"))
    c.line(M + 253, 189, M + 253, 272)
    para(c, "350 ml", style("cup_350", 27, 29, WHITE, "Aptos-Bold"), M + 282, 242, 120, 34)
    para(c, "rozšíření v průběhu roku 2027", S["white_body"], M + 282, 207, 205, 24)

    rounded(c, M, 74, W - 2*M, 72, RED_PALE, HexColor("#F6B8BE"), 12)
    para(c, "Jednotný design bude postupně nasazován napříč sítí. Cílem je, aby zákazník poznal službu OLMIKA nejen podle automatu, ale i podle každého vydaného nápoje.",
         style("cups_note", 10, 13.5, SLATE, "Aptos", TA_CENTER), M + 25, 124, W - 2*M - 50, 45)
    c.showPage()


def page_five_clothing(c):
    page_base(c, 5)
    para(c, "FIREMNÍ KULTURA 2027", S["eyebrow"], M, H - 104, W - 2*M, 14)
    para(c, "Jedna značka. Jeden tým. Jednotný vzhled.",
         style("clothing_title", 31, 32, INK, "Aptos-Bold"), M, H - 122, W - 2*M, 70)
    para(c,
         "Na jaře 2027 chceme dokončit firemní identitu také v oblečení. Každý operátor dostane sladěnou sadu pro každodenní provoz a reprezentaci OLMIKA u zákazníků.",
         S["lead"], M, H - 190, W - 2*M, 48)

    rounded(c, M, 323, W - 2*M, 300, WHITE, LINE, 15)
    c.drawImage(ImageReader(str(CLOTHING)), M + 17, 350, W - 2*M - 34, 244,
                preserveAspectRatio=True, mask="auto", anchor="c")
    para(c, "Vizuální koncept · výsledné střihy a materiály ověříme před výrobou v reálném provozu.",
         style("clothing_caption", 8.2, 10, MUTED, "Aptos", TA_CENTER), M + 35, 342, W - 2*M - 70, 18)

    gap = 12
    card_w = (W - 2*M - 2*gap) / 3
    metric_card(c, M, 190, card_w, "01", "Tričko", "Lehká základní vrstva pro každodenní práci.")
    metric_card(c, M + card_w + gap, 190, card_w, "02", "Mikina", "Praktická vrstva pro sklad, cestu i lokalitu.", COFFEE)
    metric_card(c, M + 2*(card_w + gap), 190, card_w, "03", "Vesta", "Odolná reprezentativní vrstva s kapsami.", HexColor("#15925C"))

    rounded(c, M, 72, W - 2*M, 88, INK, radius=14)
    para(c, "PŘEDPOKLÁDANÉ ZAVEDENÍ", style("clothing_e", 8.5, 10, RED, "Aptos-Bold"), M + 20, 139, 190, 14)
    para(c, "Jaro 2027", style("clothing_date", 25, 27, WHITE, "Aptos-Bold"), M + 20, 116, 190, 32)
    para(c, "Kompletní sada pro každého operátora", S["white_body"], M + 270, 125, 235, 28)
    c.showPage()


def schedule_band(c, x, y, w, color, title, days, subtitle):
    rounded(c, x, y, w, 77, WHITE, LINE, 12)
    c.setFillColor(color)
    c.rect(x, y, 7, 77, fill=1, stroke=0)
    para(c, title, S["h3"], x + 20, y + 59, w - 40, 20)
    para(c, days, style(f"days_{y}", 15, 17, color, "Aptos-Bold"), x + 20, y + 38, w - 40, 20)
    para(c, subtitle, S["small"], x + 20, y + 18, w - 40, 16)


def person_column(c, x, top, w, initials, color, name, text):
    rounded(c, x, top - 111, w, 111, WHITE, LINE, 12)
    rounded(c, x + 12, top - 48, 36, 36, color, radius=10)
    c.setFillColor(WHITE)
    c.setFont("Aptos-Bold", 11)
    c.drawCentredString(x + 30, top - 35, initials)
    para(c, name, S["h3"], x + 58, top - 17, w - 70, 22)
    para(c, text, S["small"], x + 12, top - 59, w - 24, 49)


def metric_card(c, x, y, w, value, label, comparison, color=RED):
    rounded(c, x, y, w, 101, WHITE, LINE, 12)
    para(c, value, style(f"metric_{x}_{y}", 27, 29, color, "Aptos-Bold"), x + 15, y + 82, w - 30, 34)
    para(c, label, S["h3"], x + 15, y + 46, w - 30, 20)
    para(c, comparison, S["tiny"], x + 15, y + 24, w - 30, 24)


def page_six_msk(c):
    page_base(c, 6)
    para(c, "MORAVSKOSLEZSKÝ KRAJ", S["eyebrow"], M, H - 104, W - 2*M, 14)
    para(c, "Změna se už projevuje v datech.", S["title"], M, H - 122, W - 2*M, 70)
    para(c,
         "Po předání potravinové trasy Veroniky Jirdové Michalu Punčochářovi sledujeme rychlejší doplňování i vyšší počet doplněných kusů za provozní minutu. Výsledek je zatím pilotní, ale směr je jednoznačný.",
         S["lead"], M, H - 190, W - 2*M, 48)

    gap = 11
    card_w = (W - 2*M - 2*gap) / 3
    metric_card(c, M, 518, card_w, "+111 %", "kusů za minutu", "3,96 nyní oproti 1,88 dříve")
    metric_card(c, M + card_w + gap, 518, card_w, "−35 %", "času na automat", "23,1 min nyní oproti 35,3 min dříve", HexColor("#15925C"))
    metric_card(c, M + 2*(card_w + gap), 518, card_w, "+49 %", "kusů za trasový den", "402 nyní oproti 270 dříve", COFFEE)

    para(c,
         "Metodika: dokončené potravinové návštěvy v Moravskoslezském kraji. Veronika 20. 10.–24. 11. 2026 (16 dnů), Michal 25. 11.–4. 12. 2026 (5 dnů). Čas lokalit s více automaty je sloučen, aby se nezapočítával dvakrát. Jde o první provozní srovnání, které budeme dál ověřovat.",
         style("method", 7.8, 9.8, MUTED), M + 8, 502, W - 2*M - 16, 43)

    para(c, "Nové rozdělení odpovědnosti", S["h2"], M, 447, W - 2*M, 28)
    band_gap = 13
    band_w = (W - 2*M - band_gap) / 2
    schedule_band(c, M, 350, band_w, RED, "Michal · potraviny", "PO · ST · PÁ", "Moravskoslezský kraj")
    schedule_band(c, M + band_w + band_gap, 350, band_w, COFFEE, "Lukáš · káva", "PO · ČT", "Ostrava a Moravskoslezský kraj")

    rounded(c, M, 215, W - 2*M, 112, INK, radius=15)
    para(c, "KÁVOVÁ TRASA", style("coffee_data_e", 8.5, 10, RED, "Aptos-Bold"), M + 18, 306, 150, 14)
    para(c, "10 automatů / 5 lokalit", style("coffee_data_h", 21, 23, WHITE, "Aptos-Bold"), M + 18, 282, 225, 28)
    para(c, "Lukáš zvládl v prvním úplném sledovaném dni 10 kávových automatů. Na procentní srovnání je zatím pouze jeden celý den, proto ho zveřejníme až po delší řadě dat.",
         S["white_body"], M + 268, 303, 243, 70)

    rounded(c, M, 79, W - 2*M, 113, WHITE, LINE, 13)
    para(c, "Jižní Morava zatím beze změny", S["h2"], M + 17, 169, 236, 28)
    para(c,
         "Nové rozdělení potraviny / káva se nyní týká Moravskoslezského kraje. Na jižní Moravě a Vysočině zatím ponecháváme současný způsob obsluhy a vyhodnotíme jej samostatně.",
         S["body"], M + 17, 136, 236, 62)
    c.setStrokeColor(LINE)
    c.line(M + 273, 95, M + 273, 176)
    para(c, "Proč změna funguje", S["h2"], M + 293, 169, 218, 28)
    para(c,
         "Specializace omezuje překládání zásob, zpřesňuje nakládku a dává každému operátorovi jasnou odpovědnost za jeden typ provozu.",
         S["body"], M + 293, 136, 218, 62)
    c.showPage()


def wage_box(c, x, y, w, value, title, detail, color=RED):
    rounded(c, x, y, w, 121, WHITE, LINE, 13)
    para(c, value, style(f"wage_{x}_{y}", 27, 29, color, "Aptos-Bold"), x + 16, y + 100, w - 32, 34)
    para(c, title, S["h3"], x + 16, y + 62, w - 32, 22)
    para(c, detail, S["small"], x + 16, y + 38, w - 32, 35)


def page_seven_wages(c):
    page_base(c, 7)
    para(c, "ODMĚŇOVÁNÍ 2027", S["eyebrow"], M, H - 104, W - 2*M, 14)
    para(c, "Vyšší základ a nový bonus za každou odpracovanou směnu.",
         style("wage_title", 29, 30, INK, "Aptos-Bold"), M, H - 122, W - 2*M, 72)
    para(c,
         "Zvýšení základní mzdy jsme provedli s předstihem. Od 1. ledna 2027 k němu přidáváme stravenkový bonus 130 Kč za každou skutečně odpracovanou směnu.",
         S["lead"], M, H - 190, W - 2*M, 48)

    gap = 13
    card_w = (W - 2*M - 2*gap) / 3
    wage_box(c, M, 495, card_w, "30 000 Kč", "nová základní mzda", "Původní základ 27 500 Kč; navýšení o 2 500 Kč.")
    wage_box(c, M + card_w + gap, 495, card_w, "+9,1 %", "růst základu", "Samotná základní mzda je vyšší téměř o desetinu.", HexColor("#15925C"))
    wage_box(c, M + 2*(card_w + gap), 495, card_w, "130 Kč", "za odpracovanou směnu", "Nový stravenkový bonus platný od 1. 1. 2027.", COFFEE)

    rounded(c, M, 300, W - 2*M, 165, INK, radius=16)
    para(c, "PŘÍKLAD PŘI 20 ODPRACOVANÝCH SMĚNÁCH", style("wage_example_e", 8.5, 10, RED, "Aptos-Bold"), M + 20, 441, 300, 14)
    para(c, "30 000 + 2 600 = 32 600 Kč", style("wage_example", 25, 28, WHITE, "Aptos-Bold"), M + 20, 413, 345, 34)
    para(c, "Základní mzda", S["white_body"], M + 20, 369, 110, 18)
    para(c, "+", style("plus", 15, 17, MUTED, "Aptos-Bold"), M + 126, 369, 20, 18)
    para(c, "20 × 130 Kč", S["white_body"], M + 148, 369, 100, 18)
    c.setStrokeColor(HexColor("#414856"))
    c.line(M + 365, 321, M + 365, 443)
    para(c, "+18,5 %", style("total_growth", 28, 30, WHITE, "Aptos-Bold"), M + 387, 408, 115, 36)
    para(c, "celkové měsíční plnění oproti původnímu základu 27 500 Kč", S["white_body"], M + 387, 365, 112, 52)

    para(c, "Co procento znamená", S["h2"], M, 272, W - 2*M, 28)
    para(c,
         "Při 20 směnách je celkové měsíční plnění vyšší o 5 100 Kč, tedy o 18,5 %. Při 21 směnách činí 32 730 Kč a růst dosahuje 19,0 %. Skutečná částka se proto každý měsíc mění podle počtu odpracovaných směn.",
         S["body"], M, 239, W - 2*M, 65)

    rounded(c, M, 85, W - 2*M, 108, RED_PALE, HexColor("#F6B8BE"), 13)
    para(c, "Důležité upřesnění", S["h3"], M + 17, 169, W - 2*M - 34, 22)
    para(c,
         "Stravenkový bonus není součástí základní mzdy. Nárok vzniká za skutečně odpracovanou směnu; uvedené příklady proto slouží jako srozumitelný model, nikoli jako pevná měsíční částka.",
         S["body"], M + 17, 141, W - 2*M - 34, 54)
    c.showPage()


def planning_step(c, x, y, w, number, title, detail, color=RED):
    rounded(c, x, y, w, 91, WHITE, LINE, 12)
    rounded(c, x + 13, y + 48, 30, 30, color, radius=9)
    c.setFillColor(WHITE)
    c.setFont("Aptos-Bold", 10)
    c.drawCentredString(x + 28, y + 58, number)
    para(c, title, S["h3"], x + 53, y + 76, w - 66, 22)
    para(c, detail, S["small"], x + 13, y + 39, w - 26, 34)


def page_eight_planning(c):
    page_base(c, 8)
    para(c, "NOVĚ V OLVENDU", S["eyebrow"], M, H - 104, W - 2*M, 14)
    para(c, "Trasa se plánuje podle práce, ne podle fixních 20 minut.", S["title"], M, H - 122, W - 2*M, 75)
    para(c,
         "Každý večer se připravuje trasa pouze na následující den. OLVEND propojí aktuální stav automatu, očekávaný prodej do předpokládaného příjezdu a pořadí zastávek. Výsledkem je realističtější nakládka i časový plán.",
         S["lead"], M, H - 202, W - 2*M, 58)

    rounded(c, M, 500, W - 2*M, 92, INK, radius=16)
    para(c, "POTRAVINOVÉ AUTOMATY", style("food_metric_e", 8.5, 10, RED, "Aptos-Bold"), M + 20, 571, 180, 14)
    para(c, "17,5 sekundy za plánovaný kus", style("food_metric", 23, 26, WHITE, "Aptos-Bold"), M + 20, 552, 315, 32)
    para(c, "Čas se počítá z celkového plánovaného doplnění bez zaokrouhlování každého automatu.", S["white_body"], M + 342, 564, 168, 48)

    para(c, "Jak vznikne zítřejší plán", S["h2"], M, 472, W - 2*M, 28)
    gap = 11
    step_w = (W - 2*M - 2*gap) / 3
    planning_step(c, M, 363, step_w, "1", "Stav večer", "OLVEND vezme poslední známý stav zásob a cílové naplnění automatu.")
    planning_step(c, M + step_w + gap, 363, step_w, "2", "Prodej do příjezdu", "Dopočítá očekávaný prodej od večera do času, kdy má operátor přijet.")
    planning_step(c, M + 2*(step_w + gap), 363, step_w, "3", "Kusy a čas", "Určí doporučené doplnění, pořadí zastávek a plánovaný čas obsluhy.")

    left_w = 252
    right_x = M + left_w + 17
    right_w = W - M - right_x
    rounded(c, M, 180, left_w, 155, WHITE, LINE, 13)
    para(c, "Co operátor uvidí ráno", S["h2"], M + 16, 315, left_w - 32, 28)
    para(c,
         "• přidělenou trasu a pořadí zastávek<br/>• doporučenou nakládku podle plánu<br/>• realističtější čas návratu<br/>• společně vedené automaty na stejné lokalitě",
         S["body"], M + 16, 280, left_w - 32, 90)

    rounded(c, right_x, 180, right_w, 155, RED_PALE, HexColor("#F6B8BE"), 13)
    para(c, "Důležité pro práci", S["h2"], right_x + 16, 315, right_w - 32, 28)
    para(c,
         "Plán je provozní odhad, ne důvod ke zkrácení kontroly nebo úklidu. Skutečný fyzický stav má vždy přednost. Pokud množství nebo pořadí zjevně nesedí, nahlaste to vedoucímu před odjezdem nebo přímo z trasy.",
         S["body"], right_x + 16, 280, right_w - 32, 92)

    rounded(c, M, 53, W - 2*M, 99, WHITE, LINE, 13)
    c.setFillColor(COFFEE)
    c.rect(M, 53, 7, 99, fill=1, stroke=0)
    para(c, "Kávové automaty zatím beze změny", S["h3"], M + 21, 131, 238, 22)
    para(c, "Pro plánování zůstává pevná norma 20 minut na automat. Přesnější model připravíme až z dostatečně spolehlivých dat.", S["small"], M + 21, 105, 238, 45)
    c.setStrokeColor(LINE)
    c.line(M + 279, 67, M + 279, 137)
    para(c, "Kde plán najdete", S["h3"], M + 299, 131, 205, 22)
    para(c, "Mobilní aplikace OLVEND  ›  Dnes  ›  Moje trasa", S["small"], M + 299, 105, 205, 35)
    c.showPage()


def build():
    OUT.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(OUT), pagesize=A4, pageCompression=1)
    c.setTitle("Bulletin OLMIKA - uzavření roku 2026 a plán pro rok 2027")
    c.setAuthor("OLMIKA s.r.o.")
    c.setSubject("Výsledky roku 2026, projekty 2027, firemní identita, odměňování a plánování tras")
    page_one(c)
    page_two_review(c)
    page_three_projects(c)
    page_four_cups(c)
    page_five_clothing(c)
    page_six_msk(c)
    page_seven_wages(c)
    page_eight_planning(c)
    c.save()
    print(OUT)


if __name__ == "__main__":
    build()
