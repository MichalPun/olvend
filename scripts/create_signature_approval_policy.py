from pathlib import Path

from docx import Document
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor


ROOT = Path('/Users/michalpuncochar/Documents/New project')
OUT = ROOT / 'output' / 'documents'
LOGO = ROOT / 'assets' / 'ad-agency' / 'LOGO_NEW_2025.png'
OUT.mkdir(parents=True, exist_ok=True)

RED = 'E30613'
INK = '171A20'
MUTED = '687080'
PALE = 'F3F4F6'
LIGHT_RED = 'FFF2F3'
LINE = 'D9DDE3'


def shade(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn('w:shd'))
    if shd is None:
        shd = OxmlElement('w:shd')
        tc_pr.append(shd)
    shd.set(qn('w:fill'), fill)


def border(cell, color=LINE, size='5'):
    tc_pr = cell._tc.get_or_add_tcPr()
    borders = tc_pr.first_child_found_in('w:tcBorders')
    if borders is None:
        borders = OxmlElement('w:tcBorders')
        tc_pr.append(borders)
    for edge in ('top', 'left', 'bottom', 'right'):
        el = borders.find(qn('w:' + edge))
        if el is None:
            el = OxmlElement('w:' + edge)
            borders.append(el)
        el.set(qn('w:val'), 'single')
        el.set(qn('w:sz'), size)
        el.set(qn('w:space'), '0')
        el.set(qn('w:color'), color)


def no_border(cell):
    tc_pr = cell._tc.get_or_add_tcPr()
    borders = tc_pr.first_child_found_in('w:tcBorders')
    if borders is None:
        borders = OxmlElement('w:tcBorders')
        tc_pr.append(borders)
    for edge in ('top', 'left', 'bottom', 'right'):
        el = borders.find(qn('w:' + edge))
        if el is None:
            el = OxmlElement('w:' + edge)
            borders.append(el)
        el.set(qn('w:val'), 'nil')


def margins(cell, top=120, start=140, bottom=120, end=140):
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in('w:tcMar')
    if tc_mar is None:
        tc_mar = OxmlElement('w:tcMar')
        tc_pr.append(tc_mar)
    for tag, value in [('top', top), ('start', start), ('bottom', bottom), ('end', end)]:
        node = tc_mar.find(qn('w:' + tag))
        if node is None:
            node = OxmlElement('w:' + tag)
            tc_mar.append(node)
        node.set(qn('w:w'), str(value))
        node.set(qn('w:type'), 'dxa')


def font(run, size=None, bold=None, color=None):
    run.font.name = 'Arial'
    run._element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:ascii'), 'Arial')
    run._element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:hAnsi'), 'Arial')
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color:
        run.font.color.rgb = RGBColor.from_string(color)


def add_page_field(paragraph):
    run = paragraph.add_run()
    begin = OxmlElement('w:fldChar')
    begin.set(qn('w:fldCharType'), 'begin')
    instr = OxmlElement('w:instrText')
    instr.set(qn('xml:space'), 'preserve')
    instr.text = ' PAGE '
    separate = OxmlElement('w:fldChar')
    separate.set(qn('w:fldCharType'), 'separate')
    text = OxmlElement('w:t')
    text.text = '1'
    end = OxmlElement('w:fldChar')
    end.set(qn('w:fldCharType'), 'end')
    run._r.extend([begin, instr, separate, text, end])
    font(run, 8, color=MUTED)


def setup_doc():
    doc = Document()
    section = doc.sections[0]
    section.page_width = Cm(21)
    section.page_height = Cm(29.7)
    section.top_margin = Cm(2.15)
    section.bottom_margin = Cm(1.7)
    section.left_margin = Cm(2.05)
    section.right_margin = Cm(2.05)
    section.header_distance = Cm(0.65)
    section.footer_distance = Cm(0.7)

    normal = doc.styles['Normal']
    normal.font.name = 'Arial'
    normal._element.rPr.rFonts.set(qn('w:ascii'), 'Arial')
    normal._element.rPr.rFonts.set(qn('w:hAnsi'), 'Arial')
    normal.font.size = Pt(10.2)
    normal.font.color.rgb = RGBColor.from_string(INK)
    normal.paragraph_format.space_after = Pt(5.5)
    normal.paragraph_format.line_spacing = 1.1

    title = doc.styles['Title']
    title.font.name = 'Arial'
    title._element.rPr.rFonts.set(qn('w:ascii'), 'Arial')
    title._element.rPr.rFonts.set(qn('w:hAnsi'), 'Arial')
    title.font.size = Pt(22)
    title.font.bold = True
    title.font.color.rgb = RGBColor.from_string(INK)
    title.paragraph_format.space_after = Pt(4)

    header = section.header
    header.paragraphs[0]._element.getparent().remove(header.paragraphs[0]._element)
    table = header.add_table(rows=1, cols=2, width=Cm(16.9))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table.columns[0].width = Cm(8.7)
    table.columns[1].width = Cm(8.2)
    for cell in table.rows[0].cells:
        no_border(cell)
        margins(cell, 0, 0, 0, 0)
        cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
    table.cell(0, 0).paragraphs[0].add_run().add_picture(str(LOGO), width=Cm(4.5))
    p = table.cell(0, 1).paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    r = p.add_run('VNITŘNÍ ŘÍDICÍ DOKUMENT')
    font(r, 7.5, True, RED)
    r = p.add_run('\nPSŘ-01/2026  •  OLMIKA s.r.o.  •  IČO 04579968')
    font(r, 7.5, False, MUTED)

    footer = section.footer
    footer.paragraphs[0]._element.getparent().remove(footer.paragraphs[0]._element)
    table = footer.add_table(rows=1, cols=2, width=Cm(16.9))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table.columns[0].width = Cm(13.5)
    table.columns[1].width = Cm(3.4)
    for cell in table.rows[0].cells:
        no_border(cell)
        margins(cell, 0, 0, 0, 0)
    p = table.cell(0, 0).paragraphs[0]
    r = p.add_run('Podpisový a schvalovací řád OLMIKA s.r.o.')
    font(r, 8, color=MUTED)
    p = table.cell(0, 1).paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    r = p.add_run('STRANA ')
    font(r, 8, True, MUTED)
    add_page_field(p)
    return doc


def heading(doc, number, title):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(9)
    p.paragraph_format.space_after = Pt(4)
    r = p.add_run(f'{number}  ')
    font(r, 13, True, RED)
    r = p.add_run(title)
    font(r, 13, True, INK)


def clause(doc, number, text):
    table = doc.add_table(rows=1, cols=2)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    table.columns[0].width = Cm(0.9)
    table.columns[1].width = Cm(16.0)
    for cell in table.rows[0].cells:
        no_border(cell)
        margins(cell, 0, 0, 0, 0)
    p = table.cell(0, 0).paragraphs[0]
    r = p.add_run(number)
    font(r, 9.2, True, RED)
    p = table.cell(0, 1).paragraphs[0]
    p.paragraph_format.space_after = Pt(5)
    r = p.add_run(text)
    font(r, 10.1, False, INK)


def add_matrix(doc):
    table = doc.add_table(rows=1, cols=5)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    widths = [3.0, 2.8, 3.9, 3.6, 3.6]
    headers = ['HODNOTA / PŘÍPAD', 'INTERNÍ SCHVÁLENÍ', 'PRÁVNÍ PODPIS', 'PLATBA', 'POZNÁMKA']
    for i, label in enumerate(headers):
        cell = table.cell(0, i)
        cell.width = Cm(widths[i])
        shade(cell, INK)
        border(cell, INK)
        margins(cell, 110, 110, 110, 110)
        r = cell.paragraphs[0].add_run(label)
        font(r, 7.1, True, 'FFFFFF')
    rows = [
        ('Do 10 000 Kč bez DPH', '1 schvalovatel', '1 člen sboru jednatelů, je-li právní podpis nutný', 'podle schváleného spisu', 'navrhovatel nesmí být jediným schvalovatelem'),
        ('10 001–100 000 Kč bez DPH', 'navrhovatel + 1 jednatel', '1 člen sboru jednatelů', 'podle schváleného spisu', 'OLVEND vyžádá schválení jednatele'),
        ('Nad 100 000 Kč bez DPH', 'předseda + další jednatel', 'předseda + další člen sboru jednatelů společně', 'dvoustupňové uvolnění', 'platí i při součtu opakovaného plnění za 12 měsíců'),
        ('Úvazek člena sboru jednatelů', 'valná hromada nad konkrétními podmínkami', 'podle způsobu jednání společnosti a samostatně zaměstnanec', 'dle schválené smlouvy', 'povinné oznámení možného střetu zájmů'),
        ('Faktura z již schválené smlouvy', 'bez nového věcného schválení, pokud odpovídá smlouvě', 'nový podpis se nevyžaduje', 'kontrola shody a splatnosti', 'odchylka vrací doklad ke schválení'),
    ]
    for row_index, row in enumerate(rows, start=1):
        cells = table.add_row().cells
        for i, text in enumerate(row):
            cells[i].width = Cm(widths[i])
            shade(cells[i], LIGHT_RED if row_index == 3 else ('FFFFFF' if row_index % 2 else PALE))
            border(cells[i])
            margins(cells[i], 110, 110, 110, 110)
            r = cells[i].paragraphs[0].add_run(text)
            font(r, 7.7, i == 0, INK)


def signature_table(doc):
    table = doc.add_table(rows=1, cols=3)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    labels = [
        ('Michal Punčochář', 'jednatel – předseda'),
        ('Oldřich Punčochář', 'jednatel'),
        ('Lukáš Urbánek', 'jednatel'),
    ]
    for i, (name, role) in enumerate(labels):
        cell = table.cell(0, i)
        cell.width = Cm(5.63)
        no_border(cell)
        margins(cell, 350, 130, 0, 130)
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        r = p.add_run('........................................\n')
        font(r, 8, False, MUTED)
        r = p.add_run(name)
        font(r, 9.4, True, INK)
        r = p.add_run(f'\n{role}')
        font(r, 8.5, False, MUTED)


def build():
    doc = setup_doc()
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(8)
    p.paragraph_format.space_after = Pt(2)
    r = p.add_run('VNITŘNÍ SMĚRNICE 01/2026')
    font(r, 8, True, RED)
    p = doc.add_paragraph(style='Title')
    p.add_run('Podpisový a schvalovací řád')
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(10)
    r = p.add_run('Jednotné schvalování smluv, objednávek, výdajů, plateb a personálních dokumentů v OLVENDU')
    font(r, 10.4, False, MUTED)

    meta = doc.add_table(rows=1, cols=4)
    meta.alignment = WD_TABLE_ALIGNMENT.CENTER
    meta.autofit = False
    for i, (label, value) in enumerate([
        ('Dokument', 'PSŘ-01/2026'),
        ('Vydání', '1.0'),
        ('Schválení', '10. 12. 2026'),
        ('Účinnost', '10. 12. 2026'),
    ]):
        cell = meta.cell(0, i)
        cell.width = Cm(4.225)
        shade(cell, PALE)
        border(cell)
        margins(cell)
        r = cell.paragraphs[0].add_run(label.upper() + '\n')
        font(r, 7.1, True, MUTED)
        r = cell.paragraphs[0].add_run(value)
        font(r, 9.1, True, INK)

    heading(doc, '1', 'Účel a působnost')
    clause(doc, '1.1.', 'Tento řád stanoví jednotný postup pro vznik, věcné schválení, právní podpis, uvolnění platby a archivaci smluv, objednávek, faktur, investic, personálních dokumentů a dalších závazků společnosti OLMIKA s.r.o.')
    clause(doc, '1.2.', 'Řád se vztahuje na všechny zaměstnance a členy sboru jednatelů, kteří závazek navrhují, schvalují, podepisují, účtují nebo uvolňují k úhradě.')
    clause(doc, '1.3.', 'Interní schválení v OLVENDU nenahrazuje způsob právního jednání společnosti zapsaný v obchodním rejstříku. OLVEND musí před dokončením případu ověřit splnění obou vrstev.')

    heading(doc, '2', 'Role a princip oddělení odpovědnosti')
    clause(doc, '2.1.', 'Navrhovatel zakládá schvalovací spis, připojí dokumenty, uvede ekonomický účel, částku bez DPH, dodavatele, období a informaci, zda jde o opakované plnění.')
    clause(doc, '2.2.', 'Schvalovatel ověřuje potřebnost, rozpočet, věcnou správnost, cenu a soulad s uzavřenou smlouvou nebo objednávkou.')
    clause(doc, '2.3.', 'Právní podpis provádí osoba oprávněná zastupovat společnost. Bankovní uvolnění platby je samostatný krok a samo o sobě neznamená věcné schválení ani právní podpis.')
    clause(doc, '2.4.', 'Navrhovatel nesmí být u vlastního případu jediným schvalovatelem. Systém nepovolí přeskočení povinného kroku ani zpětné přepsání dokončeného rozhodnutí.')

    heading(doc, '3', 'Schvalovací a podpisová matice')
    add_matrix(doc)

    doc.add_page_break()
    heading(doc, '4', 'Určení hodnoty závazku')
    clause(doc, '4.1.', 'Rozhodující je hodnota právního jednání bez DPH. U opakujícího se plnění se použije součet jednotlivých plnění za po sobě jdoucích dvanáct měsíců, nikoli pouze částka jedné faktury nebo jedné měsíční splátky.')
    clause(doc, '4.2.', 'Rozdělení jednoho věcně souvisejícího závazku na více objednávek, smluv, faktur nebo plateb nesmí vést k použití nižšího schvalovacího stupně.')
    clause(doc, '4.3.', 'Není-li hodnota v době schválení přesně známá, použije se důvodně očekávaná maximální hodnota. Její navýšení nad schválený limit zakládá nový schvalovací krok.')

    heading(doc, '5', 'Elektronický podpis a auditní stopa')
    clause(doc, '5.1.', 'Každé schválení nebo podpis v OLVENDU musí být výslovným úkonem přihlášeného uživatele a musí být svázán s konkrétní verzí dokumentu, rolí podepisující osoby, časem, identitou uživatele a kontrolním otiskem dokumentu.')
    clause(doc, '5.2.', 'Po prvním podpisu se obsah dokumentu uzamkne. Jakákoli obsahová změna vytvoří novou verzi a zneplatní dosud nedokončené podpisové kroky.')
    clause(doc, '5.3.', 'OLVEND uchová protokol všech kroků včetně předložení, schválení, zamítnutí, podpisu, doručení, uvolnění platby a případného zrušení. Dokončený protokol nelze běžným uživatelským oprávněním měnit ani mazat.')
    clause(doc, '5.4.', 'U pracovněprávního dokumentu se zaměstnanci po dokončení podpisu odešle úplné vyhotovení na jeho soukromou elektronickou adresu, kterou pro tento účel písemně sdělil a která není v dispozici zaměstnavatele.')

    heading(doc, '6', 'Faktury, opakované výdaje a platby')
    clause(doc, '6.1.', 'Faktura odpovídající dříve schválené smlouvě nebo objednávce neprochází znovu věcným schválením, pokud sedí dodavatel, cena, období, plnění, bankovní údaje a zbývající limit.')
    clause(doc, '6.2.', 'Odchylka v ceně, bankovních údajích, množství, období nebo předmětu plnění vrací doklad do schvalovacího spisu. AI smí navrhnout shodu, ale nesmí sama schválení vytvořit ani obejít.')
    clause(doc, '6.3.', 'Platební příkaz ani jeho export do banky nezamyká fakturu a nepředstavuje potvrzení úhrady. Úhrada se potvrdí až spárováním skutečného bankovního pohybu.')

    heading(doc, '7', 'Střet zájmů a personální dokumenty')
    clause(doc, '7.1.', 'Je-li smluvní stranou člen sboru jednatelů, OLVEND vždy založí samostatný korporační krok s oznámením možného střetu zájmů a s rozhodnutím nejvyššího orgánu nad konkrétními podmínkami smlouvy nebo dodatku.')
    clause(doc, '7.2.', 'Jedna osoba může podepisovat tentýž dokument ve více právně odlišných rolích pouze tehdy, jsou-li role odděleně označeny a každý podpis má vlastní auditní záznam.')

    heading(doc, '8', 'Závěrečná ustanovení')
    clause(doc, '8.1.', 'Výjimku z tohoto řádu lze připustit pouze písemným rozhodnutím sboru jednatelů, které uvede důvod, rozsah a dobu trvání výjimky. Zákonný způsob jednání společnosti nelze interní výjimkou změnit.')
    clause(doc, '8.2.', 'Tento řád byl schválen níže podepsanými členy sboru jednatelů a nabývá účinnosti dne 10. 12. 2026. V OLVENDU bude veden jako aktivní schvalovací politika verze 1.0.')

    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(10)
    r = p.add_run('V Blučině dne 10. 12. 2026')
    font(r, 10, False, MUTED)
    signature_table(doc)

    path = OUT / 'Podpisovy_a_schvalovaci_rad_OLMIKA_2026.docx'
    doc.save(path)
    print(path)


if __name__ == '__main__':
    build()
