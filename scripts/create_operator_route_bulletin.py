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
OUT = ROOT / "output/pdf/OLVEND_bulletin_novy_model_a_planovani_tras_2026-12.pdf"
ICON = ROOT / "icons/icon-192.png"
PHOTO = ROOT / "assets/rheavendors-luce-x2.jpg"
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
    c.drawRightString(W - M, 18, f"{page}/3")


def project(c, x, y, w, number, title, detail):
    c.setStrokeColor(LINE)
    c.setLineWidth(1)
    c.line(x, y + 74, x + w, y + 74)
    c.setFillColor(RED)
    c.setFont("Aptos-Bold", 9)
    c.drawString(x, y + 55, number)
    para(c, title, S["h3"], x, y + 42, w, 20)
    para(c, detail, S["small"], x, y + 20, w, 26)


def page_one(c):
    page_base(c, 1)
    para(c, "ZMĚNA, KTERÁ MÁ JASNÝ DŮVOD", S["eyebrow"], M, H - 104, W - 2*M, 14)
    c.setFillColor(RED)
    c.rect(M, H - 211, 7, 91, fill=1, stroke=0)
    para(c, "Rosteme. A měníme způsob zásobování.", S["title"], M + 19, H - 116, W - 2*M - 19, 78)
    para(c,
         "OLMIKA vstupuje do roku 2027 s novými projekty a modernizací technologií. Růst ale nemůže být pouze o počtu automatů. Musí jít ruku v ruce se stabilní kvalitou, pravidelnou obsluhou a jasnou odpovědností. V první fázi se nový model týká Ostravy a Moravskoslezského kraje.",
         S["lead"], M + 19, H - 191, W - 2*M - 19, 68)

    left_w = 302
    gap = 18
    right_x = M + left_w + gap
    right_w = W - M - right_x

    para(c, "Kvalita je hlavním důvodem změny", S["h2"], M, 585, left_w, 28)
    para(c,
         "Zkušenosti z posledního období ukázaly, že společné zásobování potravinových a kávových automatů nezajišťovalo kvalitu vždy na úrovni, kterou od sebe očekáváme. Proto v první fázi přistupujeme k rozdělení tras podle typu automatů v Ostravě a Moravskoslezském kraji.",
         S["body"], M, 554, left_w, 95)

    para(c, "Specializace místo improvizace", S["h2"], M, 458, left_w, 28)
    para(c,
         "Potravinové a kávové automaty mají rozdílné zásoby, servisní potřeby i rytmus návštěv. Jejich oddělení v Moravskoslezském kraji umožní operátorům soustředit se na jeden typ provozu, lépe připravit nakládku a převzít srozumitelnou odpovědnost za výsledek.",
         S["body"], M, 427, left_w, 90)

    rounded(c, M, 263, left_w, 75, INK, radius=14)
    para(c, "„Nejde jen o to zvládnout více automatů. Chceme každý automat obsluhovat lépe.“",
         style("quote", 14.5, 17, WHITE, "Aptos-Bold"), M + 18, 318, left_w - 36, 50)

    rounded(c, right_x, 278, right_w, 307, WHITE, LINE, 15)
    c.drawImage(ImageReader(str(PHOTO)), right_x + 14, 360, right_w - 28, 190,
                preserveAspectRatio=True, mask="auto", anchor="c")
    para(c, "Sportisimo: modernizace, nikoli rozšíření", S["h3"], right_x + 15, 345, right_w - 30, 34)
    para(c, "Stávající automaty budou nahrazeny novými modely. Počet lokalit se tím nemění.",
         S["small"], right_x + 15, 306, right_w - 30, 28)

    para(c, "Nové projekty roku 2027", S["h2"], M, 247, W - 2*M, 28)
    col_gap = 18
    col_w = (W - 2*M - 2*col_gap) / 3
    project(c, M, 107, col_w, "01", "Nemocnice Opava", "Nová instalace celkem 11 automatů.")
    project(c, M + col_w + col_gap, 107, col_w, "02", "Teplárny Přerov", "Nová instalace pro příští rok.")
    project(c, M + 2*(col_w + col_gap), 107, col_w, "03", "Luhačovice", "Nové instalace ve dvou léčebných domech.")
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


def page_two(c):
    page_base(c, 2)
    para(c, "NOVÝ MODEL V PRAXI", S["eyebrow"], M, H - 104, W - 2*M, 14)
    para(c, "Jasnější rytmus. Jasnější odpovědnost.", S["title"], M, H - 122, W - 2*M, 70)
    para(c,
         "Nový koncept pro Ostravu a Moravskoslezský kraj začínáme zavádět okamžitě. Přesné složení jednotlivých tras se může během přechodného období dolaďovat, základní směr je však daný.",
         S["lead"], M, H - 190, W - 2*M, 48)

    band_gap = 13
    band_w = (W - 2*M - band_gap) / 2
    schedule_band(c, M, 537, band_w, RED, "Potravinové automaty", "PO · ST · PÁ", "Moravskoslezský kraj 3x týdně")
    schedule_band(c, M + band_w + band_gap, 537, band_w, COFFEE, "Kávové automaty", "PO · ČT", "Ostrava a Moravskoslezský kraj")

    para(c, "Jižní Morava a Vysočina jsou dnes většinou obsluhovány společně. Ověříme také variantu potraviny PO/ST/PÁ a káva ÚT/ČT; rozhodnou skutečné kilometry, čas a kvalita obsluhy.",
         style("region_note", 7.9, 9.5, SLATE, "Aptos", TA_CENTER), M + 25, 527, W - 2*M - 50, 22)

    para(c, "Jak bude probíhat přechod", S["h2"], M, 487, W - 2*M, 28)
    para(c,
         "Do konce roku budeme přesné složení tras dolaďovat podle reálného vytížení a potřeb jednotlivých míst. Ve čtvrtek se na Ostravě dočasně střídají Lukáš Urbánek a Kristýna Dvořáková. Od ledna převezme pravidelnou kávovou trasu Lukáš a Kristýna se soustředí na jižní Moravu a Vysočinu.",
         style("transition_body", 9.7, 13.2, SLATE), M, 456, W - 2*M, 72)

    para(c, "Rozdělení od ledna 2027", S["h2"], M, 374, W - 2*M, 28)
    cg = 12
    cw = (W - 2*M - 2*cg) / 3
    person_column(c, M, 342, cw, "KD", HexColor("#15925C"), "Kristýna Dvořáková", "Jižní Morava a Vysočina - dnes většinou společně; oddělení ověříme podle km")
    person_column(c, M + cw + cg, 342, cw, "MP", RED, "Michal Punčochář", "Hodonínsko 1x týdně a potravinové automaty v Moravskoslezském kraji 3x týdně")
    person_column(c, M + 2*(cw + cg), 342, cw, "LU", COFFEE, "Lukáš Urbánek", "Kávové automaty v Moravskoslezském kraji")

    rounded(c, M, 75, W - 2*M, 150, INK, radius=16)
    para(c, "Kristýno, děkujeme.", style("thanks_h", 21, 23, WHITE, "Aptos-Bold"), M + 20, 199, 238, 30)
    para(c,
         "Kristýna Dvořáková odvádí opravdu dobrou práci. Vážíme si jejího spolehlivého přístupu a jsme rádi, že je součástí týmu OLMIKA.",
         S["white_body"], M + 20, 165, 238, 72)
    c.setStrokeColor(HexColor("#414856"))
    c.setLineWidth(1)
    c.line(M + 277, 94, M + 277, 207)
    para(c, "NOVÝ BENEFIT OD 1. 1. 2027", style("benefit_e", 8.5, 10, RED, "Aptos-Bold"), M + 299, 198, 210, 14)
    para(c, "120 Kč", style("benefit_num", 27, 29, WHITE, "Aptos-Bold"), M + 299, 174, 210, 34)
    para(c, "stravenkový paušál za každou odpracovanou směnu", S["white_body"], M + 299, 140, 205, 42)

    para(c,
         "Personální informace: Veronika Jirdová ukončila své působení v OLMIKA. Její dosavadní trasa je během přechodného období rozdělena mezi ostatní operátory.",
         style("personnel_note", 8.3, 10.5, SLATE, "Aptos", TA_CENTER), M + 35, 57, W - 2*M - 70, 34)
    c.showPage()


def planning_step(c, x, y, w, number, title, detail, color=RED):
    rounded(c, x, y, w, 91, WHITE, LINE, 12)
    rounded(c, x + 13, y + 48, 30, 30, color, radius=9)
    c.setFillColor(WHITE)
    c.setFont("Aptos-Bold", 10)
    c.drawCentredString(x + 28, y + 58, number)
    para(c, title, S["h3"], x + 53, y + 76, w - 66, 22)
    para(c, detail, S["small"], x + 13, y + 39, w - 26, 34)


def page_three(c):
    page_base(c, 3)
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
    c.setTitle("Bulletin OLMIKA - nový model zásobování a plánování tras")
    c.setAuthor("OLMIKA s.r.o.")
    c.setSubject("Kvalita, růst, nový model zásobování a plánování tras v OLVENDu")
    page_one(c)
    page_two(c)
    page_three(c)
    c.save()
    print(OUT)


if __name__ == "__main__":
    build()
