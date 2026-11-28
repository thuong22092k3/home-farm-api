"""Build the detailed, standalone design specification for the proposal demo."""

from io import BytesIO
from pathlib import Path
import re
import textwrap

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.shared import Inches, Pt, RGBColor
from PIL import Image, ImageDraw, ImageFont

from build_final_docx import arrow, element, field, figure
from demo_design_data import DEMO_RULES, FEATURES, MODELS, USE_CASE_RELATIONS, USE_CASE_SPECS

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT.parent / "output" / "docx" / "Nhóm 4_Thiet ke chi tiet Demo Function.docx"
FONT = Path("/System/Library/Fonts/Supplemental")
INK, LINE, FILL = "#182431", "#526479", "#edf2f6"


def font(size, bold=False):
    return ImageFont.truetype(str(FONT / ("Arial Bold.ttf" if bold else "Arial.ttf")), size)


def center(draw, xy, text, size=26, bold=False):
    draw.multiline_text(xy, text, font=font(size, bold), anchor="mm", align="center", fill=INK)


def picture(doc, image, caption, width=6.55):
    blob = BytesIO()
    image.save(blob, "PNG")
    blob.seek(0)
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.keep_with_next = True
    paragraph.paragraph_format.space_after = Pt(1)
    paragraph.paragraph_format.line_spacing = 1
    shape = paragraph.add_run().add_picture(blob, width=Inches(width))
    shape._inline.docPr.set("descr", caption)
    p = doc.add_paragraph(caption, "Caption")
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(1)
    p.paragraph_format.space_after = Pt(4)


def model_picture(doc, models, number, uml, *, combined=False):
    cols = 5 if combined else 2
    pitch = 525 if combined else 735
    box_width = pitch - 45 if combined else 675
    width = cols*pitch
    count = (len(models) + cols - 1) // cols
    boxes = {}
    record = list(models.items())
    row_heights = [0] * count
    for index, (_, (fields, methods)) in enumerate(record):
        height = 78 + 25 * len(fields.split(", "))
        if uml:
            height += 17 + 25 * len(methods.split("; "))
        row_heights[index // cols] = max(row_heights[index // cols], height + 45)
    image = Image.new("RGB", (width, sum(row_heights)), "white")
    draw = ImageDraw.Draw(image)
    for index, (name, (fields, methods)) in enumerate(record):
        x = 20 + (index % cols) * pitch
        y = 20 + sum(row_heights[:index // cols])
        lines = fields.split(", ")
        operations = methods.split("; ") if uml else []
        height = 78 + 25 * len(lines) + (17 + 25 * len(operations) if operations else 0)
        boxes[name] = (x, y, x + box_width, y + height)
    for child, (fields, _) in record:
        for parent in dict.fromkeys(re.findall(r"→(\w+)", fields)):
            if parent not in boxes or parent == child:
                continue
            x,y,r,b = boxes[child]
            u,v,s,t = boxes[parent]
            if y == v:
                a,z = ((r,y+42),(u,v+42)) if x < u else ((x,y+42),(s,v+42))
            else:
                a,z = ((x+340,y),(u+340,t)) if y > v else ((x+280,b),(u+280,v))
            arrow(draw,a,z)
    for name, (fields, methods) in record:
        x,y,r,b = boxes[name]
        draw.rectangle((x,y,r,b),fill="white",outline=LINE,width=3)
        draw.rectangle((x,y,r,y+54),fill=FILL,outline=LINE,width=2)
        center(draw,((x+r)/2,y+27),name,30,True)
        for pos, line in enumerate(fields.split(", ")):
            label = ("− " if uml else "") + line
            size = 23
            while font(size).getlength(label) > box_width - 30:
                size -= 1
            draw.text((x+15,y+68+25*pos),label,font=font(size),fill=INK)
        if uml:
            baseline = y+68+25*len(fields.split(", "))
            draw.line((x,baseline,r,baseline),fill=LINE,width=2)
            for pos, method in enumerate(methods.split("; ")):
                draw.text((x+18,baseline+10+25*pos),"+ "+method,font=font(23),fill=INK)
    caption = ("Sơ đồ lớp toàn hệ thống" if uml else "ERD toàn hệ thống") if combined else (
        f"{'Class Diagram' if uml else 'ERD'} {number}. {GROUPS[number-1]}"
    )
    picture(doc,image,caption,width=min(15.0, 8.45*image.width/image.height) if combined else 6.55)


def use_case(doc, data, width=6.55):
    code,title,*_ = data
    actor, others, *_ = USE_CASE_SPECS[code]
    image = Image.new("RGB",(1450,365),"white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((280,15,1170,350),outline=LINE,width=3)
    center(draw,(725,42),"HOME FARM",26,True)
    for x,label in [(130,actor), *((1310,label) for label in others)]:
        y = 112
        draw.ellipse((x-13,y-41,x+13,y-15),outline=INK,width=3)
        draw.line((x,y-15,x,y+25),fill=INK,width=3)
        draw.line((x-23,y+3,x+23,y+3),fill=INK,width=3)
        draw.line((x-19,y+48,x,y+25,x+19,y+48),fill=INK,width=3)
        center(draw,(x,y+81),textwrap.fill(label,16),23)
    draw.line((155,115,440,127),fill=LINE,width=3)
    if others:
        draw.line((1285,115,1010,127),fill=LINE,width=3)
    draw.ellipse((440,75,1010,184),fill=FILL,outline=LINE,width=2)
    center(draw,(725,130),textwrap.fill(title,39),27,True)
    required, alternative = USE_CASE_RELATIONS[code]
    for j, label in enumerate([required, alternative]):
        x = 510+430*j
        for dash in range(0, 100, 20):
            a, b = dash/100, min(dash+12, 100)/100
            draw.line((725+(x-725)*a,184+71*a,725+(x-725)*b,184+71*b),fill=LINE,width=2)
        tip, tail = ((x,255),(x+29,245)) if j == 0 else ((725,184),(750,191))
        arrow(draw,tail,tip)
        center(draw,(x+(65 if j == 0 else -65),217),"«include»" if j == 0 else "«extend»",20)
        draw.ellipse((x-193,255,x+193,335),fill="white",outline=LINE,width=2)
        center(draw,(x,295),textwrap.fill(label,28),23)
    picture(doc,image,f"{code} · Use Case Diagram",width=width)


def activity(doc, data, width=6.55):
    code = data[0]
    actor, others, _, steps, alternatives, *_ = USE_CASE_SPECS[code]
    image = Image.new("RGB",(1450,145 + 128*len(steps)),"white")
    draw = ImageDraw.Draw(image)
    height = image.height
    # For each feature, these are the main-path steps handled by System.
    system_steps = {
        "F01": {2,4,5}, "F02": {2,4,5,6}, "F03": {2,4}, "F04": {3,4},
        "F05": {2,3,5}, "F06": {2,4}, "F07": {2,4}, "F08": {2,3,5},
        "F09": {2,4}, "F10": {2,4},
    }
    roles = [actor, "System", others[0] if others else "Nhánh thay thế"]
    for lane, label in enumerate(roles):
        x = 15 + lane*475
        draw.rectangle((x,10,x+475,height-10),outline=LINE,width=2)
        draw.rectangle((x,10,x+475,60),fill=FILL,outline=LINE,width=2)
        center(draw,(x+237,35),label,24,True)
    draw.ellipse((240,67,264,91),fill=INK)
    point = (252,91)
    for i, step in enumerate(steps,1):
        lane = 1 if i in system_steps[code] else 0
        if others and step.startswith(others[0]) and lane == 0:
            lane = 2
        x,y = 252+lane*475, 143+(i-1)*128
        arrow(draw,point,(x,y-42))
        draw.rounded_rectangle((x-203,y-42,x+203,y+42),radius=13,fill=FILL,outline=LINE,width=2)
        center(draw,(x,y),textwrap.fill(f"{i}. {step}",39),19)
        branches = [b.split(". ",2)[:2] for b in alternatives if b.startswith(str(i))]
        point = (x,y+42)
        if branches:
            diamond_y = y+61
            draw.polygon([(x,diamond_y-12),(x+16,diamond_y),(x,diamond_y+12),(x-16,diamond_y)],fill="white",outline=LINE)
            draw.line((*point,x,diamond_y-12),fill=LINE,width=2)
            direction = -1 if lane == 2 else 1
            arrow(draw,(x+16*direction,diamond_y),(x+80*direction,diamond_y))
            labels = " / ".join(f"{key} {condition.rstrip('.')}" for key, condition in branches)
            center(draw,(x+190*direction,diamond_y+3),textwrap.fill(labels,28),15,True)
            point = (x,diamond_y+12)
    x,y = point
    arrow(draw,point,(x,y+21))
    draw.ellipse((x-13,y+21,x+13,y+47),outline=INK,width=3)
    draw.ellipse((x-7,y+27,x+7,y+41),fill=INK)
    picture(doc,image,f"{code} · Activity Diagram",width=width)


def sequence(doc, data, width=6.55):
    code,*_,message = data
    messages = message.split(";")
    database_results = {
        "F01": "Trả giá, hiệu lực và suất còn lại", "F02": "Trả số tiền và hạn giữ chỗ",
        "F03": "Trả hợp đồng và trạng thái vụ", "F04": "Trả ID và trạng thái công bố",
        "F05": "Trả số đo, mốc thời gian và chất lượng", "F06": "Trả ID tin và trạng thái gửi",
        "F07": "Trả kết quả kiểm định của đợt", "F08": "Trả lịch và trạng thái bàn giao",
        "F09": "Trả số tiền và chứng từ đối soát", "F10": "Trả quyền thao tác và tồn khả dụng",
    }
    index = max(i for i,item in enumerate(messages) if item.startswith("1>2:"))
    if index+1 == len(messages) or not messages[index+1].startswith("2>1:"):
        messages.insert(index+1, "2>1:"+database_results[code])
    height = 284 + len(messages)*54
    image = Image.new("RGB",(1450,height),"white")
    draw = ImageDraw.Draw(image)
    xs = [220,725,1230]
    for x,label in zip(xs,["User","System","Database"]):
        draw.rectangle((x-155,14,x+155,77),fill=FILL,outline=LINE,width=2)
        center(draw,(x,45),textwrap.fill(label,20),24,True)
        for y in range(77,height-10,17):
            draw.line((x,y,x,min(y+10,height-10)),fill=LINE,width=2)
    for index, item in enumerate(messages,1):
        participants, label = item.split(":",1)
        a,b = [int(n) for n in participants.split(">")]
        if 3 in (a,b):
            endpoint = 1 if code in {"F02", "F05"} else 0
            a,b = [endpoint if n == 3 else n for n in (a,b)]
        y = 109 + (index-1)*54
        if a == b:
            x = xs[a]
            draw.line((x,y-8,x+70,y-8,x+70,y+8),fill=LINE,width=2)
            arrow(draw,(x+70,y+8),(x,y+8))
        else:
            arrow(draw,(xs[a],y),(xs[b],y))
        available = abs(xs[a]-xs[b])-18 if a != b else 470
        words = f"{index}. {label}"
        size = 24
        while font(size).getlength(words)>available and size>16:
            size -= 1
        center(draw,((xs[a]+xs[b])/2 if a != b else xs[a]+240,y-19),words,size)
    y = 113 + len(messages)*54
    question, success, alternate, _ = DEMO_RULES[code]
    draw.rectangle((60,y-25,1390,y+123),outline=LINE,width=2)
    draw.rectangle((60,y-25,140,y+9),fill=FILL,outline=LINE,width=2)
    center(draw,(100,y-8),"alt",22,True)
    draw.rectangle((145,y-20,1320,y+117),fill="white")
    draw.text((160,y-13),f"[Có] {question}",font=font(22,True),fill=INK)
    arrow(draw,(725,y+40),(220,y+40))
    draw.text((755,y+17),success,font=font(22),fill=INK)
    draw.line((62,y+57,1388,y+57),fill=LINE,width=2)
    branch_ids = ", ".join(item.split(". ",1)[0] for item in USE_CASE_SPECS[code][4])
    draw.text((160,y+65),f"[Ngoại lệ {branch_ids}]",font=font(22,True),fill=INK)
    arrow(draw,(725,y+109),(220,y+109))
    draw.text((755,y+86),alternate,font=font(22),fill=INK)
    picture(doc,image,f"{code} · Sequence Diagram",width=width)


GROUPS = ["Danh tính, lô và livestream", "Đặt gói và thanh toán", "Nhật ký, IoT và AI",
          "Tương tác và thông báo", "Thu hoạch, giao nhận và đối soát", "Đánh giá, OCOP và chia sẻ dư"]


def build():
    doc = Document()
    page = doc.sections[0]
    page.page_width, page.page_height = Inches(8.27), Inches(11.69)
    page.top_margin = page.bottom_margin = Inches(.75)
    page.left_margin = page.right_margin = Inches(.82)
    page.different_first_page_header_footer = True
    normal = doc.styles["Normal"]
    normal.font.name = "Times New Roman"
    normal.font.size = Pt(11.5)
    normal.paragraph_format.space_after = Pt(7)
    normal.paragraph_format.line_spacing = 1.12
    for name,size in [("Title",27),("Heading 1",18),("Heading 2",15),("Caption",10.5)]:
        style = doc.styles[name]
        style.font.name = "Times New Roman"
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor(0,0,0)
        pr = style.element.get_or_add_pPr()
        borders = pr.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}pBdr")
        if borders is not None:
            pr.remove(borders)
    foot = page.footer.paragraphs[0]
    foot.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    field(foot,"PAGE",2)
    title = doc.add_paragraph("Thiết kế chi tiết kịch bản demo Home Farm","Title")
    title.paragraph_format.space_before = Pt(95)
    doc.add_paragraph("Nhóm 4 · Hệ kinh doanh điện tử · IS6101.11.CH")
    doc.add_paragraph("Tài liệu thiết kế đi kèm báo cáo cuối kỳ")
    doc.add_paragraph("Nguồn nghiệp vụ: Proposal dự án, phần Kịch bản tính năng cụ thể trên app (tr. 24–25) và quy trình bốn giai đoạn (tr. 29–30). Các sơ đồ mô tả thiết kế mục tiêu, gồm cả phạm vi chưa triển khai.")
    doc.add_page_break()
    doc.add_paragraph("Mục lục","Title")
    entries = [("Sơ đồ tổng quan",3),("ERD theo nhóm nghiệp vụ",5),("Class Diagram theo nhóm nghiệp vụ",11)]
    entries.extend((f"{data[0]} {data[1]}",17+2*i) for i,data in enumerate(FEATURES))
    for label,number in entries:
        p = doc.add_paragraph(label)
        p.paragraph_format.tab_stops.add_tab_stop(Inches(6.5),WD_TAB_ALIGNMENT.RIGHT,WD_TAB_LEADER.DOTS)
        p.add_run(f"\t{number}")
    overview = [("Use case tổng quan",["USECASE"]),("Luồng hoạt động và trình tự tổng quan",["ACTIVITY","DEMOSEQ"])]
    for heading, diagrams in overview:
        doc.add_page_break()
        doc.add_heading(heading,1)
        for i,key in enumerate(diagrams,1):
            figure(doc,key,i)
        if diagrams == ["USECASE"]:
            doc.add_paragraph("Điều kiện trước. Nhà vườn và lô đã được duyệt, người dùng có quyền tương ứng, và dữ liệu demo đã được chuẩn bị.")
            doc.add_paragraph("Kịch bản chính. Khách khám phá và đặt lô (F01–F02), nhà vườn kích hoạt vụ (F03), hai bên theo dõi và tương tác (F04–F06), sau đó kiểm định, bàn giao, đối soát và đánh giá (F07–F10).")
            doc.add_paragraph("Ngoại lệ. Lô hết suất, phiên thanh toán hết hạn, nhật ký mất kết nối, QA không đạt hoặc không hoàn tất giao nhận. Xem đặc tả tương ứng cho điều kiện dừng và xử lý.")
            doc.add_paragraph("Điều kiện sau. Đơn hoàn tất khi có xác nhận nhận hàng. Ví và đánh giá chỉ phản ánh bản ghi hợp lệ. Mua OCOP là nhánh độc lập.")
    for is_uml in [False,True]:
        for i, models in enumerate(MODELS,1):
            doc.add_page_break()
            doc.add_heading(f"{'Class Diagram' if is_uml else 'ERD'} {i} {GROUPS[i-1]}",1)
            if is_uml:
                doc.add_paragraph("Mỗi lớp ghi đầy đủ thuộc tính thuộc phạm vi mô hình và hành vi chính. Dấu − chỉ thuộc tính. Dấu + chỉ phương thức nghiệp vụ.")
            else:
                doc.add_paragraph("PK là khóa chính, FK là khóa ngoại, UQ là ràng buộc duy nhất, ref là tham chiếu logic giữa kho dữ liệu và ? là trường có thể bỏ trống.")
            model_picture(doc,models,i,is_uml)
            relationships = [
                f"{name}.{line.split(':')[0]} → {line.split('→')[-1].strip()}"
                for name,(fields,_) in models.items()
                for line in fields.split(", ") if "→" in line
            ]
            if relationships:
                doc.add_paragraph("Quan hệ nội nhóm và liên nhóm. " + " · ".join(relationships) + ".")
            if not is_uml:
                doc.add_paragraph("Mặc định một bản ghi cha liên kết nhiều bản ghi con. Khóa ngoại có UQ giới hạn mỗi cha tối đa một con; ký hiệu ? cho phép bản ghi con chưa có tham chiếu.")
    for data in FEATURES:
        code,title,actor,external,pre,main,exception,post,*_ = data
        doc.add_page_break()
        doc.add_heading(f"{code} {title}",1)
        for label,value in [("Tác nhân chính",actor),("Tác nhân phối hợp",external),
                            ("Điều kiện trước",pre),("Luồng chính",main.replace("; ", " → ")),
                            ("Luồng thay thế",exception),("Điều kiện sau",post)]:
            p = doc.add_paragraph()
            p.add_run(label+". ").bold = True
            p.add_run(value)
        use_case(doc,data)
        doc.add_page_break()
        doc.add_heading(f"{code} Luồng hoạt động và trình tự",2)
        activity(doc,data)
        sequence(doc,data)
    OUTPUT.parent.mkdir(parents=True,exist_ok=True)
    doc.save(OUTPUT)


if __name__ == "__main__":
    build()
