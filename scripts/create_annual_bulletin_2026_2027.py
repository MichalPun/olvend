from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "output/pdf/OLMIKA_rocni_bulletin_2026_a_plan_2027.pdf"

ICON = ROOT / "icons/icon-192.png"
RHEA_2027 = ROOT / "assets/operator-bulletin/rhea-caffe-europa-touch-pro-2027.jpeg"
RHFS1 = ROOT / "assets/machine-overview/models/rheavendors-rhfs1-touch.jpg"
CLOTHING = ROOT / "assets/operator-bulletin/olmika-operator-clothing-concept-2027.png"
CUPS = [
    ROOT / "assets/operator-bulletin/cups/olmika-cup-180-front.jpeg",
    ROOT / "assets/operator-bulletin/cups/olmika-cup-180-logo.jpeg",
    ROOT / "assets/operator-bulletin/cups/olmika-cup-180-recycling.jpeg",
]
LOGOS = [
    ROOT / "assets/machine-overview/partner-vitar.png",
    ROOT / "assets/machine-overview/partners/osram.jpg",
    ROOT / "assets/machine-overview/partner-hanak.png",
    ROOT / "assets/machine-overview/partners/panep.png",
]

FONT = ROOT / "assets/fonts/Aptos-Narrow.ttf"
FONT_BOLD = ROOT / "assets/fonts/Aptos-Narrow-Bold.ttf"
pdfmetrics.registerFont(TTFont("Aptos", str(FONT)))
pdfmetrics.registerFont(TTFont("Aptos-Bold", str(FONT_BOLD)))

W, H = A4
M = 42

RED = HexColor("#E30613")
RED_DARK = HexColor("#A6000A")
RED_PALE = HexColor("#FFF1F2")
INK = HexColor("#171C26")
SLATE = HexColor("#4F5A6D")
MUTED = HexColor("#778195")
LINE = HexColor("#DCE1E8")
BG = HexColor("#F4F6F8")
WHITE = HexColor("#FFFFFF")
GREEN = HexColor("#14875A")
BLUE = HexColor("#2E69B3")
COFFEE = HexColor("#805339")


def ps(name, size, leading=None, color=INK, font="Aptos", align=TA_LEFT):
    return ParagraphStyle(
        name=name,
        fontName=font,
        fontSize=size,
        leading=leading or size * 1.35,
        textColor=color,
        alignment=align,
        spaceBefore=0,
        spaceAfter=0,
    )


STYLE = {
    "eyebrow": ps("eyebrow", 9.5, 12, RED, "Aptos-Bold"),
    "lead": ps("lead", 13, 18, SLATE),
    "h2": ps("h2", 19, 22, INK, "Aptos-Bold"),
    "h3": ps("h3", 13.5, 16, INK, "Aptos-Bold"),
    "body": ps("body", 11.2, 15.8, SLATE),
    "body_b": ps("body_b", 11.2, 15.8, INK, "Aptos-Bold"),
    "small": ps("small", 9.5, 13, SLATE),
    "tiny": ps("tiny", 8.5, 11, MUTED),
    "white": ps("white", 11.2, 15.5, WHITE),
    "white_h": ps("white_h", 20, 23, WHITE, "Aptos-Bold"),
}


def para(c, text, style, x, top, width, max_height=500):
    p = Paragraph(text, style)
    _, height = p.wrap(width, max_height)
    p.drawOn(c, x, top - height)
    return height


def rounded(c, x, y, w, h, fill=WHITE, stroke=None, radius=14, line=1):
    c.setLineWidth(line)
    c.setFillColor(fill)
    c.setStrokeColor(stroke or fill)
    c.roundRect(x, y, w, h, radius, fill=1, stroke=1 if stroke else 0)


def draw_cover_image(c, path, x, y, w, h, darken=0):
    image = ImageReader(str(path))
    iw, ih = image.getSize()
    scale = max(w / iw, h / ih)
    dw, dh = iw * scale, ih * scale
    c.saveState()
    clip = c.beginPath()
    clip.rect(x, y, w, h)
    c.clipPath(clip, stroke=0, fill=0)
    c.drawImage(image, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh, mask="auto")
    if darken:
        c.setFillColorRGB(0, 0, 0, alpha=darken)
        c.rect(x, y, w, h, fill=1, stroke=0)
    c.restoreState()


def page_base(c, page, section=None, dark=False):
    c.setFillColor(INK if dark else BG)
    c.rect(0, 0, W, H, fill=1, stroke=0)
    if not dark:
        c.drawImage(ImageReader(str(ICON)), M, H - 59, 34, 34, preserveAspectRatio=True, mask="auto")
        c.setFillColor(INK)
        c.setFont("Aptos-Bold", 18)
        c.drawString(M + 43, H - 47, "OLMIKA")
        c.setFillColor(MUTED)
        c.setFont("Aptos-Bold", 8.5)
        c.drawRightString(W - M, H - 43, section or "ROČNÍ BULLETIN 2026 / 2027")
        c.setStrokeColor(LINE)
        c.line(M, H - 69, W - M, H - 69)
    c.setFillColor(HexColor("#A9B0BD") if dark else MUTED)
    c.setFont("Aptos", 8)
    c.drawString(M, 18, "OLMIKA s.r.o.  |  LIDÉ · KVALITA · RŮST")
    c.drawRightString(W - M, 18, f"{page}/12")


def section_head(c, eyebrow, title, lead=None, title_size=30):
    para(c, eyebrow, STYLE["eyebrow"], M, H - 96, W - 2 * M, 16)
    para(c, title, ps(f"title_{eyebrow}", title_size, title_size + 2, INK, "Aptos-Bold"), M, H - 118, W - 2 * M, 82)
    if lead:
        para(c, lead, STYLE["lead"], M, H - 192, W - 2 * M, 72)


def story_block(c, x, top, w, heading, text, accent=RED, max_h=170):
    c.setFillColor(accent)
    c.rect(x, top - 7, 32, 4, fill=1, stroke=0)
    heading_height = para(c, heading, STYLE["h2"], x, top - 18, w, 52)
    return para(c, text, STYLE["body"], x, top - 30 - heading_height, w, max_h)


def stat(c, x, y, w, value, label, note, color=RED):
    rounded(c, x, y, w, 101, WHITE, LINE, 13)
    para(c, value, ps(f"stat_{x}_{y}", 27, 29, color, "Aptos-Bold"), x + 15, y + 82, w - 30, 32)
    para(c, label, STYLE["h3"], x + 15, y + 48, w - 30, 21)
    para(c, note, STYLE["tiny"], x + 15, y + 25, w - 30, 24)


def photo_card(c, path, x, y, w, h, caption=None):
    rounded(c, x, y, w, h, WHITE, LINE, 13)
    draw_cover_image(c, path, x + 9, y + 34 if caption else y + 9, w - 18, h - 43 if caption else h - 18)
    if caption:
        para(c, caption, STYLE["tiny"], x + 12, y + 25, w - 24, 18)


def page_1(c):
    page_base(c, 1, dark=True)
    draw_cover_image(c, RHEA_2027, W * 0.50, 0, W * 0.50, H, darken=0.25)
    c.setFillColor(RED)
    c.rect(0, 0, 11, H, fill=1, stroke=0)
    c.drawImage(ImageReader(str(ICON)), M, H - 86, 50, 50, preserveAspectRatio=True, mask="auto")
    c.setFillColor(WHITE)
    c.setFont("Aptos-Bold", 24)
    c.drawString(M + 63, H - 67, "OLMIKA")
    para(c, "ROČNÍ BULLETIN", ps("cover_eye", 10, 12, RED, "Aptos-Bold"), M, H - 156, 235, 16)
    para(c, "Rok 2026 jsme uzavřeli růstem. Rok 2027 musí být hlavně o kvalitě.",
         ps("cover_title", 35, 38, WHITE, "Aptos-Bold"), M, H - 181, 275, 190)
    para(c,
         "Otevřené ohlédnutí za tím, co se povedlo, co nás brzdilo a jak chceme spojit další rozvoj s lepší službou, stabilnějším týmem a jednotnou značkou.",
         ps("cover_lead", 13, 18, HexColor("#D9DEE7")), M, H - 385, 260, 110)
    rounded(c, M, 153, 212, 74, RED, radius=13)
    para(c, "UZAVŘENÍ 2026", ps("cover_box_a", 9, 11, WHITE, "Aptos-Bold"), M + 17, 205, 176, 14)
    para(c, "Výsledky · zkušenosti · plán 2027", ps("cover_box_b", 13, 16, WHITE, "Aptos-Bold"), M + 17, 187, 176, 40)
    c.setFillColor(HexColor("#CDD2DB"))
    c.setFont("Aptos", 9)
    c.drawString(M, 112, "Prosinec 2026")
    c.showPage()


def page_2(c):
    page_base(c, 2, "ÚVOD")
    section_head(c, "ROK 2026 V KOSTCE", "Vyrostli jsme rychleji, než se nám dařilo stabilizovat provoz.")
    left = 308
    story_block(c, M, 602, left, "Rok, ve kterém se OLMIKA změnila",
                "Rok 2026 nebyl jen dalším rokem provozu automatů. Byl to rok, ve kterém se začala měnit samotná firma. Síť se rozšířila, přibyly nové lokality a větší část každodenní práce se přesunula do OLVENDU. Díky tomu dnes lépe vidíme prodeje, pohyb zboží, stav tras i skutečnou práci u jednotlivých automatů.")
    story_block(c, M, 410, left, "Růst ale odkryl slabá místa",
                "S větším počtem automatů se zároveň ukázalo, že další rozvoj nelze stavět pouze na instalacích. Potřebujeme stabilní lidi, předvídatelné zásobování, přesnější plánogramy a stejnou úroveň služby na každém místě. Tam, kde tyto základy chyběly, vznikaly zbytečné náklady, opakované opravy a nespokojenost zákazníků.")
    story_block(c, M, 220, left, "Nejdůležitější zkušenost",
                "Největším výsledkem roku proto není jedno konkrétní číslo. Je jím poznání, že růst sítě má smysl jen tehdy, když současně roste kvalita práce. Právě podle toho je postaven plán pro rok 2027.", max_h=120)
    rx = M + left + 18
    rw = W - M - rx
    stat(c, rx, 510, rw, "+35 %", "celkový index tržeb", "automaty + vystavené faktury · červenec až listopad")
    stat(c, rx, 392, rw, "+40 %", "prodané kusy", "souvislá telemetrická data")
    stat(c, rx, 274, rw, "+28 %", "sledované automaty", "58 → 74 strojů v telemetrii", BLUE)
    stat(c, rx, 156, rw, "17", "nových lokalit", "30 prvních strojových umístění", GREEN)
    rounded(c, rx, 60, rw, 83, INK, radius=12)
    para(c, "Čísla jsou interně spočítána z OLVENDU. V bulletinu uvádíme trend a procenta, nikoli přesný obrat firmy.", STYLE["white"], rx + 14, 126, rw - 28, 62)
    c.showPage()


def page_3(c):
    page_base(c, 3, "VÝVOJ TRŽEB")
    section_head(c, "JAK ČÍST VÝVOJ ROKU", "Tržby nejsou jen prodeje z automatů. Patří do nich také fakturace.",
                 "Pro správný pohled na výkon firmy jsme spojili dvě části: prodeje zachycené telemetrií a vystavené faktury. Výsledek proto lépe odpovídá skutečnému obchodnímu výkonu než samotná data z automatů.")
    chart_x, chart_y, chart_w, chart_h = M, 386, W - 2 * M, 190
    rounded(c, chart_x, chart_y, chart_w, chart_h, INK, radius=16)
    para(c, "INDEX CELKOVÝCH TRŽEB · ČERVENEC = 100", ps("chart_e", 9, 11, RED, "Aptos-Bold"), chart_x + 20, chart_y + chart_h - 18, 320, 16)
    values = [100, 107, 137, 133, 135]
    months = ["ČERVENEC", "SRPEN", "ZÁŘÍ", "ŘÍJEN", "LISTOPAD"]
    gx, gy, gw, gh = chart_x + 30, chart_y + 42, chart_w - 60, 105
    for level in [100, 120, 140]:
        yy = gy + (level - 90) / 50 * gh
        c.setStrokeColor(HexColor("#3E4654"))
        c.setLineWidth(0.7)
        c.line(gx, yy, gx + gw, yy)
        c.setFillColor(HexColor("#AAB2BF"))
        c.setFont("Aptos", 8)
        c.drawRightString(gx - 8, yy - 3, str(level))
    points = []
    for i, value in enumerate(values):
        px = gx + i * gw / 4
        py = gy + (value - 90) / 50 * gh
        points.append((px, py))
    c.setStrokeColor(RED)
    c.setLineWidth(3)
    path = c.beginPath()
    path.moveTo(*points[0])
    for point in points[1:]:
        path.lineTo(*point)
    c.drawPath(path, stroke=1, fill=0)
    for i, ((px, py), value, month) in enumerate(zip(points, values, months)):
        c.setFillColor(RED if i else WHITE)
        c.circle(px, py, 5, fill=1, stroke=0)
        c.setFillColor(WHITE)
        c.setFont("Aptos-Bold", 9)
        c.drawCentredString(px, py + 12, str(value))
        c.setFillColor(HexColor("#C7CDD7"))
        c.setFont("Aptos-Bold", 8)
        c.drawCentredString(px, gy - 19, month)
    col_gap = 24
    col_w = (W - 2 * M - col_gap) / 2
    story_block(c, M, 352, col_w, "Co je v grafu zahrnuto",
                "Součet obsahuje tržby z automatů i vystavené faktury ve stavu vystaveno nebo uhrazeno. Ve sledovaném období představovala fakturace přibližně třetinu až dvě pětiny měsíčního výkonu. Její vynechání proto původní pohled výrazně zkreslovalo.", max_h=150)
    story_block(c, M + col_w + col_gap, 352, col_w, "Co graf neříká",
                "Růst není čistým měřítkem efektivity. Ve stejném období se počet automatů s telemetrií zvýšil z 58 na 74. Vývoj tedy kombinuje lepší prodej, nové instalace i postupné zpřesňování dat. Pro rozhodování budeme tyto vlivy dál oddělovat.", BLUE, 150)
    rounded(c, M, 75, W - 2 * M, 66, RED_PALE, HexColor("#F2BCC0"), 12)
    para(c, "Proč bez přesných částek?", STYLE["h3"], M + 16, 124, 160, 20)
    para(c, "Bulletin může být sdílen v širším týmu. Trend a index ukazují směr dostatečně přesně, aniž bychom zveřejňovali citlivý obrat firmy.", STYLE["body"], M + 180, 126, W - 2 * M - 196, 48)
    c.showPage()


def page_4(c):
    page_base(c, 4, "SÍŤ A INSTALACE")
    section_head(c, "KDE JSME V ROCE 2026 VYROSTLI", "Sedmnáct nových lokalit. Každá z nich znamená nový závazek.")
    story_block(c, M, 604, 300, "Nejde jen o počet automatů",
                "V evidenci roku 2026 je 17 lokalit s prvním umístěním a celkem 30 prvních strojových instalací. Rozšíření nám otevřelo nové regiony i nové typy zákazníků: výrobní podniky, zdravotnictví, školství, sportovní areály a sociální služby.")
    story_block(c, M, 414, 300, "Instalací práce teprve začíná",
                "Každý nový automat potřebuje správný sortiment, pravidelný servis, dostupného operátora a kontrolu výsledků. Právě v roce 2026 jsme se přesvědčili, že rychlá instalace bez dobře připraveného následného provozu může firmu zatížit více, než kolik jí přinese.")
    story_block(c, M, 228, 300, "Co z toho plyne pro rok 2027",
                "Nové projekty budeme spouštět až s jasnou odpovědností za trasu, zásobování a servis. Součástí rozhodnutí bude i vyhodnocení očekávaného prodeje a kapacity lidí v daném regionu.", GREEN, 120)
    rx = 366
    rw = W - M - rx
    rounded(c, rx, 292, rw, 325, WHITE, LINE, 15)
    para(c, "NOVÁ MÍSTA V EVIDENCI 2026", ps("location_e", 9, 11, RED, "Aptos-Bold"), rx + 18, 595, rw - 36, 16)
    locations = [
        "Ridera Bohemia", "Obědy Blučina", "TEXTILOMANIE", "ViaPharma", "Sportisimo",
        "Vitar", "OU a PrŠ Hlučín", "HANÁK Kojetín", "Konzervatoř Kroměříž",
        "EK Hodonín", "RÖHLIG Holubice", "Domov seniorů Břeclav", "MORAVSKÁ MODELÁRNA Uničov",
        "Renostav Jedlí", "OSRAM Bruntál", "PANEP Rosice", "Karel Kaňák Rohatec",
    ]
    y = 566
    for i, name in enumerate(locations, 1):
        c.setFillColor(RED if i <= 5 else INK)
        c.setFont("Aptos-Bold", 9.3)
        c.drawString(rx + 18, y, f"{i:02d}")
        c.setFillColor(SLATE)
        c.setFont("Aptos", 9.7)
        c.drawString(rx + 47, y, name)
        y -= 15.6
    para(c, "Seznam vychází z prvních umístění vedených v OLVENDU.", STYLE["tiny"], rx + 18, 315, rw - 36, 22)
    rounded(c, rx, 83, rw, 185, INK, radius=15)
    para(c, "VÝBĚR PARTNERŮ ROKU", ps("partner_e", 9, 11, RED, "Aptos-Bold"), rx + 18, 246, rw - 36, 16)
    logo_w = (rw - 56) / 2
    for i, logo in enumerate(LOGOS):
        lx = rx + 16 + (i % 2) * (logo_w + 8)
        ly = 180 - (i // 2) * 67
        rounded(c, lx, ly, logo_w, 50, WHITE, radius=7)
        c.drawImage(ImageReader(str(logo)), lx + 5, ly + 5, logo_w - 10, 40, preserveAspectRatio=True, mask="auto", anchor="c")
    c.showPage()


def page_5(c):
    page_base(c, 5, "LIDÉ")
    section_head(c, "NEJVĚTŠÍ PROBLÉM ROKU 2026", "Nebyly to automaty. Byli to lidé a stabilita každodenní práce.")
    left_w = 298
    story_block(c, M, 602, left_w, "Hledali jsme spolehlivé partnery",
                "Během roku se nám opakovaně nedařilo najít lidi, kteří by dlouhodobě zvládali samostatnou práci v terénu, odpovědnost za zboží a současně profesionální vystupování u zákazníka. Každá personální změna přinášela další zaučení, přesuny tras a nejistotu v tom, zda bude služba provedena správně a včas.")
    story_block(c, M, 382, left_w, "Pozitivní výjimkou je Kristýna",
                "Kristýna se naopak osvědčila jako spolehlivá součást týmu. Její příklad potvrzuje, že když člověk dostane jasná pravidla, funkční nástroje a prostor převzít odpovědnost, dokáže se rychle zapojit a být pro firmu skutečným partnerem.", GREEN, 150)
    story_block(c, M, 202, left_w, "Co změníme",
                "V roce 2027 chceme zlepšit výběr lidí, praktičtější zaučení i průběžnou zpětnou vazbu. Očekávání musí být srozumitelná od prvního dne a výkon se bude posuzovat podle reálné kvality služby, nikoli jen podle odjeté trasy.", BLUE, 130)
    rx = M + left_w + 20
    rw = W - M - rx
    rounded(c, rx, 407, rw, 211, INK, radius=16)
    para(c, "MORAVSKOSLEZSKÝ KRAJ", ps("msk_e", 9, 11, RED, "Aptos-Bold"), rx + 18, 595, rw - 36, 16)
    para(c, "Nové rozdělení práce už ukazuje lepší výsledky.", STYLE["white_h"], rx + 18, 567, rw - 36, 58)
    para(c, "Potravinové trasy převzal Michal, kávové automaty Lukáš. Cílem je méně překládání zásob, jasnější odpovědnost a větší specializace.", STYLE["white"], rx + 18, 501, rw - 36, 82)
    stats = [("+111 %", "kusů za minutu"), ("−35 %", "času na automat"), ("+49 %", "kusů za trasový den")]
    y = 364
    for value, label in stats:
        rounded(c, rx, y, rw, 62, WHITE, LINE, 11)
        para(c, value, ps(f"people_{y}", 20, 22, RED, "Aptos-Bold"), rx + 14, y + 47, 86, 26)
        para(c, label, STYLE["small"], rx + 105, y + 40, rw - 119, 30)
        y -= 75
    para(c, "Srovnání je zatím pilotní a budeme ho dál ověřovat na delším období. Jižní Morava zůstává beze změny.", STYLE["tiny"], rx, 127, rw, 45)
    c.showPage()


def page_6(c):
    page_base(c, 6, "KVALITA SLUŽBY")
    section_head(c, "RŮST NÁS NEOMLOUVÁ", "Na některých místech naše služba nebyla dostatečná. To musíme říct otevřeně.")
    story_block(c, M, 600, W - 2 * M, "Největší provozní riziko",
                "V průběhu roku zůstala místa, kde nebyly automaty dostatečně doplněné, čisté nebo správně obsloužené. V některých případech nám kvůli tomu hrozí výpověď. Pro zákazníka není podstatné, kolik instalací jsme právě zvládli nebo kolik personálních změn řešíme. Hodnotí pouze to, co vidí u svého automatu.", max_h=110)
    rounded(c, M, 320, W - 2 * M, 145, RED_DARK, radius=16)
    para(c, "STANDARD OLMIKA PRO KAŽDOU NÁVŠTĚVU", ps("quality_e", 9, 11, WHITE, "Aptos-Bold"), M + 20, 442, 300, 16)
    para(c, "Funkční automat · čisté okolí · správné ceny · doplněný sortiment · vyřešená závada · zaznamenaná práce",
         ps("quality_line", 21, 25, WHITE, "Aptos-Bold"), M + 20, 413, W - 2 * M - 40, 85)
    items = [
        ("01", "Jasná odpovědnost", "Každá lokalita bude mít konkrétního vlastníka trasy a zálohu pro případ nepřítomnosti."),
        ("02", "Kontrola výsledku", "OLVEND nebude sledovat jen návštěvu, ale také doplněné množství, fotografie, závady a opakované odchylky."),
        ("03", "Rychlá náprava", "Stížnost nebo chyba musí mít termín řešení a člověka, který za uzavření odpovídá."),
        ("04", "Pravidelná komunikace", "U ohrožených lokalit budeme aktivně ověřovat spokojenost, nečekat až na výpověď."),
    ]
    card_gap = 12
    card_w = (W - 2 * M - card_gap) / 2
    for i, (num, title, text) in enumerate(items):
        x = M + (i % 2) * (card_w + card_gap)
        y = 186 - (i // 2) * 126
        rounded(c, x, y, card_w, 112, WHITE, LINE, 12)
        para(c, num, ps(f"qnum_{i}", 11, 13, RED, "Aptos-Bold"), x + 14, y + 90, 30, 16)
        para(c, title, STYLE["h3"], x + 47, y + 92, card_w - 61, 22)
        para(c, text, STYLE["small"], x + 14, y + 58, card_w - 28, 52)
    c.showPage()


def page_7(c):
    page_base(c, 7, "DODAVATELÉ A SORTIMENT")
    section_head(c, "MĚNÍME ZPŮSOB NÁKUPU", "Od jednoho velkoobchodu přecházíme k přímým dodavatelům. Dává to smysl, ale není to zdarma.")
    col_gap = 22
    col_w = (W - 2 * M - col_gap) / 2
    story_block(c, M, 602, col_w, "Proč tuto změnu děláme",
                "Přímé odběry nám mohou přinést lepší nákupní podmínky, širší nabídku a větší kontrolu nad tím, co v automatech prodáváme. Zároveň snižují závislost na jednom dodavateli. Z dlouhodobého pohledu je to cesta k lepší marži i zajímavějšímu sortimentu.")
    story_block(c, M + col_w + col_gap, 602, col_w, "Proč je přechod náročný",
                "Každý nový dodavatel znamená jiné balení, minimální odběry, termíny závozů a někdy i odlišné rozměry výrobků. Změny se proto promítají do skladu, aut, pružin v automatech i do plánogramů. V přechodném období vznikají vyšší zásoby a jednorázové náklady.", COFFEE)
    rounded(c, M, 327, W - 2 * M, 150, INK, radius=16)
    para(c, "CO SE V ROCE 2026 NEDAŘILO", ps("supplier_e", 9, 11, RED, "Aptos-Bold"), M + 20, 454, 240, 16)
    para(c,
         "Plánogramy se někdy měnily rychleji, než jsme dokázali změnu bezpečně přenést do všech automatů. Výsledkem byly duplicity, nevhodně obsazené pružiny a zboží, které se nedalo efektivně rozdělit mezi trasy.",
         STYLE["white"], M + 20, 424, W - 2 * M - 40, 85)
    story_block(c, M, 285, col_w, "Nový princip plánogramu",
                "Výchozí plán musí odpovídat fyzickému automatu a skutečné prodejnosti. Lokální zkušenost operátora je důležitá, ale změna se musí uložit do OLVENDU, aby podle ní fungovala další nakládka a objednávka.", GREEN, 135)
    story_block(c, M + col_w + col_gap, 285, col_w, "Jak omezíme náklady",
                "Dodavatelské změny budeme zavádět po etapách, s jasným datem přechodu a doprodejem stávajících zásob. Nový sortiment nejprve ověříme na vybraných automatech a teprve potom jej rozšíříme.", BLUE, 135)
    rounded(c, M, 72, W - 2 * M, 60, RED_PALE, HexColor("#F2BCC0"), 12)
    para(c, "Cíl pro rok 2027: méně improvizace, méně mrtvé zásoby a plánogram, kterému může sklad i operátor věřit.", STYLE["body_b"], M + 18, 112, W - 2 * M - 36, 40)
    c.showPage()


def page_8(c):
    page_base(c, 8, "CO SE NEPOVEDLO")
    section_head(c, "RHEAVENDORS rhFS1", "Nový automat automaticky neznamená lepší prodej.")
    photo_card(c, RHFS1, M, 328, 226, 290, "Rheavendors rhFS1 · nasazení roku 2026")
    rx = M + 248
    rw = W - M - rx
    story_block(c, rx, 603, rw, "Očekávání se nepotvrdilo",
                "Uvedení modelů rhFS1 mělo přinést modernější vzhled a novou zákaznickou zkušenost. Reálné prodeje však zůstaly pod očekáváním. Samotná technická novinka tedy nedokázala nahradit správné umístění, vhodnou nabídku a srozumitelné ovládání.")
    story_block(c, rx, 401, rw, "Co z výsledku vyvozujeme",
                "Nejde o hledání viníka ani o rychlé odepsání technologie. Potřebujeme rozlišit, zda je problém v lokalitě, ceně, sortimentu, viditelnosti automatu nebo ve způsobu, jakým zákazník produkt chápe. Bez tohoto rozboru by přesun stroje pouze přenesl stejný problém jinam.", COFFEE)
    story_block(c, rx, 195, rw, "Nový postup pro inovace",
                "Každý nový koncept dostane předem stanovené cíle, pilotní období a porovnání s podobnou lokalitou. Teprve podle výsledku rozhodneme o rozšíření, úpravě nebo ukončení. Inovace musí být řízený test, ne drahý odhad.", GREEN, 125)
    rounded(c, M, 83, 226, 212, INK, radius=15)
    para(c, "TŘI OTÁZKY PŘED DALŠÍM PILOTEM", ps("pilot_e", 9, 11, RED, "Aptos-Bold"), M + 17, 272, 192, 16)
    para(c, "1. Jaký problém řešíme?<br/><br/>2. Podle čeho poznáme úspěch?<br/><br/>3. Co uděláme, když se výsledek nepotvrdí?", STYLE["white"], M + 17, 238, 192, 125)
    c.showPage()


def page_9(c):
    page_base(c, 9, "ROK 2027")
    section_head(c, "RŮST A OBNOVA SÍTĚ", "Minimálně 16 nových automatů a přibližně 10 výměn za nové.")
    left_w = 292
    story_block(c, M, 603, left_w, "Růst má připravený základ",
                "Minimum 16 nových automatů nevychází z obecného přání, ale z konkrétních projektů, které jsou nyní rozjednané. Největší z nich je Nemocnice Opava. Vedle nových instalací chceme přibližně deset starších automatů vyměnit za modernější technologii.")
    projects = [
        ("11", "Nemocnice Opava", "největší plánované rozšíření"),
        ("2", "Frýdecká skládka", "nová lokalita v MSK"),
        ("1", "Městský úřad Hodonín", "instalace s městem Hodonín"),
        ("2", "Luhačovice", "dva léčebné domy"),
    ]
    y = 395
    for count, name, note in projects:
        rounded(c, M, y, left_w, 74, WHITE, LINE, 12)
        para(c, count, ps(f"proj_{y}", 24, 26, RED, "Aptos-Bold"), M + 15, y + 57, 48, 30)
        para(c, name, STYLE["h3"], M + 67, y + 56, left_w - 82, 20)
        para(c, note, STYLE["tiny"], M + 67, y + 31, left_w - 82, 22)
        y -= 87
    rounded(c, M, 66, left_w, 68, RED_PALE, HexColor("#F2BCC0"), 11)
    para(c, "Teplárny Přerov jsou další příležitostí nad rámec uvedeného minima.", STYLE["small"], M + 14, 116, left_w - 28, 42)
    rx = M + left_w + 20
    rw = W - M - rx
    photo_card(c, RHEA_2027, rx, 260, rw, 358, "Rhea Caffè Europa Touch Pro · nový a obměňovaný model 2027")
    story_block(c, rx, 226, rw, "Technologie nestačí",
                "Nové automaty nasadíme tam, kde máme připravený provoz, odpovídající nabídku a člověka, který za místo převezme odpovědnost. Obměna má zvýšit spolehlivost a kvalitu služby, ne pouze zlepšit vzhled.", GREEN, 135)
    c.showPage()


def page_10(c):
    page_base(c, 10, "ZNAČKA OLMIKA")
    section_head(c, "ZNAČKA V RUKOU ZÁKAZNÍKA", "Nové kelímky sjednotí vzhled služby přímo u každého vydaného nápoje.")
    gap = 12
    card_w = (W - 2 * M - 2 * gap) / 3
    captions = ["Hlavní motiv", "Logo OLMIKA", "Materiálové označení"]
    for i, (photo, caption) in enumerate(zip(CUPS, captions)):
        x = M + i * (card_w + gap)
        photo_card(c, photo, x, 360, card_w, 255, caption)
    col_gap = 22
    col_w = (W - 2 * M - col_gap) / 2
    story_block(c, M, 326, col_w, "První fáze: 180 ml",
                "Nový firemní potisk se začne zavádět na základním kávovém kelímku 180 ml. Cílem není pouze hezčí vzhled. Jednotný kelímek pomůže zákazníkovi spojit kvalitu nápoje se značkou OLMIKA bez ohledu na typ automatu nebo lokalitu.")
    story_block(c, M + col_w + col_gap, 326, col_w, "Další krok: 350 ml",
                "V průběhu roku 2027 chceme stejný vizuální princip rozšířit také na objem 350 ml. Nejdříve ověříme dodávky, chování materiálu v automatech a reálnou spotřebu, aby změna nezpůsobila provozní problémy.", BLUE)
    rounded(c, M, 77, W - 2 * M, 65, INK, radius=12)
    para(c, "Jednotná značka vzniká v detailech: automat, kelímek, oblečení operátora i způsob, jakým komunikujeme se zákazníkem.", STYLE["white"], M + 18, 125, W - 2 * M - 36, 48)
    c.showPage()


def page_11(c):
    page_base(c, 11, "FIREMNÍ KULTURA")
    section_head(c, "LIDÉ MUSÍ BÝT VIDĚT JAKO JEDEN TÝM", "Na jaře 2027 chceme zavést jednotné oblečení a současně zlepšit odměňování.")
    photo_card(c, CLOTHING, M, 345, 300, 272, "Vizuální koncept · tričko, mikina a pracovní vesta")
    rx = M + 322
    rw = W - M - rx
    story_block(c, rx, 602, rw, "Proč oblečení není jen reklama",
                "Operátor je pro zákazníka často jediným člověkem, kterého za značkou OLMIKA osobně potká. Jednotné tričko, mikina a vesta proto zvyšují důvěryhodnost, pomáhají rozpoznat náš tým a podporují pocit, že každý patří ke stejné firmě.")
    story_block(c, rx, 395, rw, "Zavedení na jaře 2027",
                "Před výrobou ověříme střih, materiál a kapsy v běžném provozu. Oblečení musí vydržet práci ve skladu i u automatů a přitom reprezentovat OLMIKA.", GREEN, 140)
    rounded(c, M, 52, W - 2 * M, 225, INK, radius=16)
    para(c, "ODMĚŇOVÁNÍ 2027", ps("wage_e", 9, 11, RED, "Aptos-Bold"), M + 20, 253, 180, 16)
    para(c, "30 000 Kč", ps("wage_big", 31, 33, WHITE, "Aptos-Bold"), M + 20, 222, 145, 38)
    para(c, "nová základní mzda", STYLE["white"], M + 20, 181, 150, 22)
    c.setStrokeColor(HexColor("#424A58"))
    c.line(M + 178, 134, M + 178, 246)
    para(c, "+9,1 %", ps("wage_pct", 26, 28, WHITE, "Aptos-Bold"), M + 199, 222, 110, 32)
    para(c, "růst základu z 27 500 Kč", STYLE["white"], M + 199, 183, 125, 40)
    c.line(M + 337, 134, M + 337, 246)
    para(c, "130 Kč", ps("wage_bonus", 26, 28, WHITE, "Aptos-Bold"), M + 358, 222, 110, 32)
    para(c, "bonus za každou skutečně odpracovanou směnu od 1. 1. 2027", STYLE["white"], M + 358, 183, 145, 70)
    para(c, "Při 20 směnách odpovídá celkové měsíční plnění 32 600 Kč, tedy růstu o 18,5 % proti původnímu základu. Skutečná částka se mění podle počtu odpracovaných směn.",
         ps("wage_note", 9.5, 13, HexColor("#C7CED8")), M + 20, 119, W - 2 * M - 40, 60)
    c.showPage()


def page_12(c):
    page_base(c, 12, "JAK CHCEME PRACOVAT")
    section_head(c, "MÉNĚ IMPROVIZACE. VÍCE DAT A ODPOVĚDNOSTI.", "OLVEND má lidem práci usnadnit, ale nenahradí zdravý úsudek ani odpovědnost za výsledek.", title_size=28)
    steps = [
        ("01", "Plánujeme večer na další den", "Trasa vychází z posledního známého stavu, očekávaného prodeje a skutečného pořadí zastávek."),
        ("02", "Čas podle plánované práce", "U potravinových automatů počítáme plánovaný čas z množství doplňovaného zboží, ne z pevné dvacetiminutové normy."),
        ("03", "Jedna lokalita jako jeden celek", "Pokud je na místě více automatů, společný čas se nerozděluje uměle a nepřičítá se dvakrát."),
        ("04", "Skutečnost má přednost", "Doporučení systému se musí upravit, pokud fyzický stav, dostupnost zboží nebo situace na místě říká něco jiného."),
    ]
    y = 526
    for i, (num, title, text) in enumerate(steps):
        rounded(c, M, y, W - 2 * M, 83, WHITE, LINE, 12)
        rounded(c, M + 14, y + 27, 34, 34, RED if i < 2 else INK, radius=10)
        c.setFillColor(WHITE)
        c.setFont("Aptos-Bold", 9.5)
        c.drawCentredString(M + 31, y + 39, num)
        para(c, title, STYLE["h3"], M + 61, y + 61, 188, 22)
        para(c, text, STYLE["small"], M + 260, y + 61, W - M - (M + 274), 50)
        y -= 96
    rounded(c, M, 77, W - 2 * M, 156, INK, radius=16)
    para(c, "HURÁ DO ROKU 2027", ps("closing_e", 9, 11, RED, "Aptos-Bold"), M + 20, 210, 220, 16)
    para(c, "Máme větší síť, lepší data a konkrétní projekty. Teď musíme dokázat, že umíme každý den odvést stejně kvalitní práci.",
         ps("closing", 22, 26, WHITE, "Aptos-Bold"), M + 20, 181, W - 2 * M - 40, 82)
    para(c, "Děkujeme všem, kteří se na změně OLMIKA podílejí.", ps("thanks", 10.5, 14, HexColor("#C8CFD9")), M + 20, 91, W - 2 * M - 40, 24)
    c.showPage()


def build():
    OUT.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(OUT), pagesize=A4, pageCompression=1)
    c.setTitle("OLMIKA - uzavření roku 2026 a plán pro rok 2027")
    c.setAuthor("OLMIKA s.r.o.")
    c.setSubject("Roční firemní bulletin: výsledky, zkušenosti a plán 2027")
    for page in [page_1, page_2, page_3, page_4, page_5, page_6, page_7, page_8, page_9, page_10, page_11, page_12]:
        page(c)
    c.save()
    print(OUT)


if __name__ == "__main__":
    build()
