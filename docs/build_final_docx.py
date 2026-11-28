from io import BytesIO
from math import atan2, cos, sin
from pathlib import Path
import json
import os
import re

from docx import Document
from docx.enum.section import WD_SECTION_START
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_TAB_ALIGNMENT, WD_TAB_LEADER
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from PIL import Image, ImageDraw, ImageFont
from reportlab.platypus import Paragraph, Table

from build_final_report import REFERENCES, financial_content, sensitivity_content

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT.parent / "output" / "docx" / "Nhóm 4_project_final.docx"


def parts(name):
    return [s.strip().splitlines() for s in (ROOT / name).read_text().split("## ")[1:]]


def element(tag, **attrs):
    node = OxmlElement(f"w:{tag}")
    for name, value in attrs.items():
        node.set(qn(f"w:{name}"), str(value))
    return node


def field(paragraph, instruction, cached):
    paragraph.add_run()._r.append(element("fldChar", fldCharType="begin"))
    text = element("instrText")
    text.text = f" {instruction} "
    text.set("{http://www.w3.org/XML/1998/namespace}space", "preserve")
    paragraph.add_run()._r.append(text)
    paragraph.add_run()._r.append(element("fldChar", fldCharType="separate"))
    paragraph.add_run(str(cached))
    paragraph.add_run()._r.append(element("fldChar", fldCharType="end"))


def table(doc, rows, widths=None, *, spec=False):
    grid = doc.add_table(rows=0, cols=len(rows[0]))
    grid.style = "Table Grid"
    grid.autofit = False
    fractions = widths or ([.32, .68] if len(rows[0]) == 2 else [1 / len(rows[0])] * len(rows[0]))
    for col, fraction in zip(grid.columns, fractions):
        col.width = Inches(6.55 * fraction)
    borders = element("tblBorders")
    for name in ("top", "left", "bottom", "right", "insideH", "insideV"):
        borders.append(element(name, val="single", sz="4", color="D9D9D9"))
    grid._tbl.tblPr.append(borders)
    for i, row in enumerate(rows):
        cells = grid.add_row().cells
        pr = grid.rows[-1]._tr.get_or_add_trPr()
        pr.append(element("cantSplit"))
        if i == 0:
            pr.append(element("tblHeader"))
        for cell, value, fraction in zip(cells, row, fractions):
            cell.width = Inches(6.55 * fraction)
            if i == 0 or (spec and cell is cells[0]):
                cell._tc.get_or_add_tcPr().append(element("shd", fill="E9EDF0"))
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_before = Pt(2 if spec else 4)
            paragraph.paragraph_format.space_after = Pt(2 if spec else 4)
            if spec:
                paragraph.paragraph_format.line_spacing = 1.05
            run = paragraph.add_run(str(value))
            run.font.size = Pt(10.5)
            run.bold = i == 0 or (spec and cell is cells[0])


FIGURES = {
    "LOGIC": ("Kiến trúc logic mục tiêu",
        [["Web khách hàng", "Farmer/Admin Portal", "React Native\n(dự kiến)"],
         ["API Gateway · HTTPS · xác thực"],
         ["Auth và Commerce", "Payment và Logistics", "Farming và Notification"],
         ["PostgreSQL", "RabbitMQ và workers", "MongoDB và S3"]],
        [(0,0,1,0),(0,1,1,0),(0,2,1,0),(1,0,2,0),(1,0,2,1),(1,0,2,2),
         (2,0,3,0),(2,1,3,0),(2,1,3,1),(2,2,3,1),(2,2,3,2)]),
    "DEPLOY": ("Triển khai mục tiêu trên AWS",
        [["Vercel · Next.js", "MoMo · HTTPS IPN", "IoT · MQTT/TLS"],
         ["API Gateway", "MQTT Broker"],
         ["VPC Link → ALB nội bộ", "Ingestion Worker"],
         ["EKS · API và Workers"],
         ["RDS PostgreSQL", "RabbitMQ / MongoDB", "S3 / CloudFront"]],
        [(0,0,1,0),(0,1,1,0),(0,2,1,1),(1,0,2,0),(1,1,2,1),(2,0,3,0),
         (2,1,4,1),(3,0,4,0),(3,0,4,1),(3,0,4,2)]),
    "ERD": ("ERD logic cho đơn theo mùa",
        [["FARM\nfarmId PK", "PLOT\nplotId PK · farmId FK", "DIARY\ndiaryId PK · plotId ref"],
         ["USER\nuserId PK", "ORDER\norderId PK · plotId FK", "PLAN\nplanId PK"],
         ["PAYMENT\npaymentId PK · orderId FK", "CONTRACT\ncontractId PK · orderId FK", "HARVEST\nharvestId PK · orderId FK"],
         ["PAYOUT\npayoutId PK", "SHIPMENT\nshipmentId PK · harvestId FK", "QUALITY CHECK\ncheckId PK · harvestId FK"]],
        [(0,0,0,1,"1:N"),(0,1,0,2,"1:N"),(0,1,1,1,"1:N"),(1,0,1,1,"1:N"),
         (1,2,1,1,"1:N"),(1,1,2,0,"1:N"),(1,1,2,1,"1:0..1"),(1,1,2,2,"1:N"),
         (2,2,3,1,"1:N"),(2,2,3,2,"1:N"),(3,1,3,0,"0..1")]),
    "CLASS": ("Sơ đồ lớp nghiệp vụ",
        [["Plot\nplotId · status\nreserve()", "Order\norderId · status\nconfirm()"],
         ["Payment\namount · status\nconfirm()", "Contract\nstartDate · rights\nactivate()", "DiaryEntry\nplotId · activity\npublish()"],
         ["HarvestBatch\nyieldKg · qaStatus\ninspect()", "Shipment\nmethod · status\ncomplete()", "Payout\nnetAmount · status\nreconcile()"]],
        [(0,0,0,1),(0,1,1,0),(0,1,1,1),(0,0,1,2),(1,1,2,0),(2,0,2,1),(2,1,2,2)]),
    "STATE": ("Sơ đồ trạng thái đơn hàng",
        [["PENDING_PAYMENT"],
         ["EXPIRED\nNhả lô", "PAID\nIPN hợp lệ"],
         ["CONFIRMED\nNhà vườn chấp nhận", "GROWING\nKích hoạt vụ"],
         ["HARVESTED", "FULFILLING\nQA đạt", "COMPLETED"]],
        [(0,0,1,0,"15 phút"),(0,0,1,1),(1,1,2,0),(2,0,2,1),(2,1,3,0),(3,0,3,1),(3,1,3,2)]),
    "ACTIVITY": ("Sơ đồ hoạt động từ chọn lô đến giao hàng",
        [["Chọn lô và tạo giữ chỗ"],
         ["Thanh toán xác nhận?"],
         ["Hết hạn · nhả lô", "Farmer xác nhận và kích hoạt"],
         ["Nhật ký · IoT · tương tác"],
         ["Thu hoạch · QA đạt?"],
         ["Khóa lô · xử lý ngoại lệ", "Bàn giao · giao hoặc tự hái"]],
        [(0,0,1,0),(1,0,2,0,"Không"),(1,0,2,1,"Có"),(2,1,3,0),
         (3,0,4,0),(4,0,5,0,"Không"),(4,0,5,1,"Có")]),
}


def figure(doc, key, number):
    width = 1400
    regular = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 32)
    small = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial.ttf", 25)
    bold = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 32)
    if key == "USECASE":
        title = "Use Case toàn hệ thống"
        picture = Image.new("RGB", (width, 740), "white")
        draw = ImageDraw.Draw(picture)
        draw.rectangle((285, 15, 1115, 725), outline="#526479", width=3)
        draw.text((700, 42), "HỆ THỐNG HOME FARM", font=bold, anchor="mm", fill="#151e28")
        use_cases = [
            (510,125,"Tìm lô / Livestream"), (510,235,"Đặt gói và thanh toán"),
            (510,345,"Xem timeline, IoT\nvà nhắn nhà vườn"), (510,455,"Chọn giao / tự hái"),
            (510,565,"Đánh giá / Mua OCOP"),
            (890,125,"Xác nhận và kích hoạt"),
            (890,235,"Đăng nhật ký một chạm"),
            (890,345,"Thu hoạch và QA/QC"),
            (890,455,"Bàn giao theo lịch"),
            (890,565,"Đối soát / Ví nhà vườn"),
        ]
        actors = [(120,230,"User",[0,1,2,3,4]),
                  (1275,220,"Farmer/HTX",[5,6,7,8,9]), (1275,560,"Admin",[7,9])]
        for x,y,label,relations in actors:
            direction = 1 if x < 700 else -1
            for relation in relations:
                u,v,_ = use_cases[relation]
                draw.line((x+direction*23,y,u-direction*170,v),fill="#6b7b8a",width=2)
            draw.ellipse((x-12,y-38,x+12,y-14),outline="#263c4c",width=3)
            draw.line((x,y-14,x,y+15),fill="#263c4c",width=3)
            draw.line((x-20,y+1,x+20,y+1),fill="#263c4c",width=3)
            draw.line((x-16,y+33,x,y+15,x+16,y+33),fill="#263c4c",width=3)
            draw.text((x,y+43),label,font=small,anchor="mt",fill="#151e28")
        for x,y,label in use_cases:
            draw.ellipse((x-170,y-43,x+170,y+43),fill="#edf2f6",outline="#526479",width=2)
            draw.multiline_text((x,y),label,font=small,anchor="mm",align="center",fill="#151e28")
    elif key in {"SEQUENCE", "DEMOSEQ"}:
        is_demo = key == "DEMOSEQ"
        title = "Sơ đồ tuần tự toàn quy trình" if is_demo else "Sequence tạo giao dịch và xác nhận qua IPN"
        height = 825 if is_demo else 640
        picture = Image.new("RGB", (width, height), "white")
        draw = ImageDraw.Draw(picture)
        xs = [210,700,1190]
        for x, actor in zip(xs, ["User", "System", "Database"]):
            draw.rectangle((x-145, 15, x+145, 85), fill="#e9edf0", outline="#526479", width=2)
            draw.text((x, 50), actor, font=bold, anchor="mm", fill="#151e28")
            draw.line((x, 85, x, height-20), fill="#94a5b8", width=2)
        demo_messages = [
            (0,1,"Khách lọc lô và chọn gói"), (1,2,"Đọc giá và giữ suất"),
            (0,1,"Khách yêu cầu thanh toán"), (1,2,"Lưu kết quả đã xác minh"),
            (0,1,"Nhà vườn xác nhận đơn"), (1,2,"Lưu hợp đồng và trạng thái vụ"),
            (0,1,"Nhà vườn đăng nhật ký"), (1,2,"Lưu dữ liệu timeline"),
            (1,0,"Khách xem tiến độ"), (0,1,"Nhà vườn ghi thu hoạch"),
            (0,1,"Admin ghi kiểm định"), (1,2,"Lưu kiểm định và bàn giao"),
            (1,0,"Trả trạng thái giao và đối soát"),
        ]
        payment_messages = [
            (0,1,"Yêu cầu tạo phiên thanh toán"), (1,2,"Lưu lần thử và số tiền"),
            (1,0,"Trả hướng dẫn thanh toán"), (0,1,"Tra trạng thái sau khi thanh toán"),
            (1,2,"Đọc đơn và kết quả IPN đã xác minh"), (2,1,"Trả trạng thái hiện tại"),
            (1,0,"Hiển thị kết quả hoặc trạng thái chờ"),
        ]
        for index, (a, b, label) in enumerate(demo_messages if is_demo else payment_messages):
            y = 134 + index * (52 if is_demo else 55)
            arrow(draw, (xs[a], y), (xs[b], y))
            draw.text(((xs[a]+xs[b])/2, y-12), label, font=small, anchor="ms", fill="#151e28")
    else:
        title, rows, links = FIGURES[key]
        picture = Image.new("RGB", (width, len(rows)*148-17), "white")
        draw = ImageDraw.Draw(picture)
        centers = {}
        boxes = {}
        for i, row in enumerate(rows):
            for j, label in enumerate(row):
                x, y = int(width * (j+.5)/len(row)), 57+i*148
                w = 190 if len(row) > 1 else 290
                boxes[i,j] = (x-w,y-48,x+w,y+48)
                centers[i,j] = (x,y)
        for i,j,k,l,*labels in links:
            x,y = centers[i,j]
            u,v = centers[k,l]
            if y == v:
                direction = 1 if u > x else -1
                a = (boxes[i,j][2 if direction > 0 else 0],y)
                b = (boxes[k,l][0 if direction > 0 else 2],v)
            else:
                a = (x,y+48)
                b = (u,v-48)
            arrow(draw,a,b)
            if labels:
                place = ((a[0]+b[0])/2,(a[1]+b[1])/2-12)
                mark = draw.textbbox(place,labels[0],font=small,anchor="mm")
                draw.rectangle(mark,fill="white")
                draw.text(place,labels[0],font=small,anchor="mm",fill="#243343")
        for i,row in enumerate(rows):
            for j,label in enumerate(row):
                draw.rounded_rectangle(boxes[i,j],radius=12,fill="#edf2f6",outline="#526479",width=2)
                left, _, right, _ = boxes[i,j]
                font = regular
                while max(font.getlength(line) for line in label.splitlines()) > right-left-22:
                    font = font.font_variant(size=font.size-1)
                draw.multiline_text(centers[i,j],label,font=font,anchor="mm",align="center",fill="#151e28")
    stream = BytesIO()
    picture.save(stream,"PNG")
    stream.seek(0)
    paragraph = doc.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.keep_with_next = True
    shape = paragraph.add_run().add_picture(stream,width=Inches(6.45))
    shape._inline.docPr.set("descr", title)
    caption = doc.add_paragraph(f"Hình 6.{number}. {title}", style="Caption")
    caption.alignment = WD_ALIGN_PARAGRAPH.CENTER


def arrow(draw, start, end):
    draw.line([start,end],fill="#526479",width=4)
    x,y = end
    angle = atan2(y-start[1],x-start[0])
    draw.polygon([end,(x-15*cos(angle-.50),y-15*sin(angle-.50)),
                  (x-15*cos(angle+.50),y-15*sin(angle+.50))],fill="#526479")


def section_heading(title):
    return 2 if re.match(r"^\d+\.\d+\.",title) else 1


def build():
    from build_demo_design_docx import activity, model_picture, sequence, use_case
    from demo_design_data import DEMO_RULES, FEATURES, MODELS, USE_CASE_SPECS

    sections = [s for s in parts("final-report-content.txt") if not s[0].startswith(("Phụ lục", "11. "))]
    for section in sections:
        if section[0].startswith("12. "):
            section[0] = section[0].replace("12. ", "11. ", 1)
    index = next(i for i,s in enumerate(sections) if s[0].startswith("7. "))
    sections[index:index] = parts("final-report-infrastructure.txt")
    index = next(i for i, s in enumerate(sections) if s[0].startswith("7. "))
    detailed = [
        ["6.16. ERD toàn hệ thống",
         "Mô hình dữ liệu nghiệp vụ mục tiêu của Home Farm. PK là khóa chính, FK là khóa ngoại, UQ là khóa duy nhất, ref là tham chiếu logic giữa các kho và ? là trường tùy chọn.",
         "@DETAIL_ERD"],
        ["6.17. Sơ đồ lớp toàn hệ thống",
         "Các lớp miền tương ứng với thực thể nghiệp vụ và khai báo thuộc tính cùng kiểu dữ liệu. Các phương thức công khai diễn tả hành vi mục tiêu trên từng lớp.",
         "@DETAIL_CLASS"],
    ]
    detailed += [[f"6.{18+i}. {feature[0]} {feature[1]}", f"@FEATURE_{i}"]
                 for i, feature in enumerate(FEATURES)]
    sections[index:index] = detailed
    expanded = {s[0]: s[1:] for s in parts("final-report-expanded.txt")}
    for section in sections:
        number = section[0].split(" ", 1)[0]
        section.extend(expanded.get(number, []))
    tabular = {"4.1.", "7.1.", "7.2.", "9.", "9.1.", "9.2.", "10.", "10.1.", "11."}
    page_map_path = os.environ.get("HOME_FARM_REPORT_PAGE_MAP")
    page_map = json.loads(Path(page_map_path).read_text()) if page_map_path else {}
    doc = Document()
    page = doc.sections[0]
    page.page_width, page.page_height = Inches(8.27), Inches(11.69)
    page.top_margin = page.bottom_margin = Inches(.86)
    page.left_margin = page.right_margin = Inches(.86)
    page.different_first_page_header_footer = True
    normal = doc.styles["Normal"]
    normal.font.name = "Times New Roman"
    normal.font.size = Pt(12)
    normal.paragraph_format.line_spacing = 1.23
    normal.paragraph_format.space_after = Pt(9)
    for name, size in [("Title",24),("Heading 1",17),("Heading 2",15),("Caption",11)]:
        style = doc.styles[name]
        style.font.name = "Times New Roman"
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor(0,0,0)
        properties = style.element.get_or_add_pPr()
        border = properties.find(qn("w:pBdr"))
        if border is not None:
            properties.remove(border)
    footer = page.footer.paragraphs[0]
    footer.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    field(footer,"PAGE",2)
    for line in ["ĐẠI HỌC QUỐC GIA THÀNH PHỐ HỒ CHÍ MINH",
                 "TRƯỜNG ĐẠI HỌC CÔNG NGHỆ THÔNG TIN",
                 "BÁO CÁO CUỐI KỲ HỌC PHẦN HỆ KINH DOANH ĐIỆN TỬ"]:
        paragraph = doc.add_paragraph(line)
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
        paragraph.runs[0].bold = True
    title = doc.add_paragraph("Nền tảng kết nối nông sản sạch và trải nghiệm trồng trọt số hóa",style="Title")
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title.paragraph_format.space_before = Pt(55)
    for line in ["Home Farm","Lớp IS6101.11.CH","Giảng viên hướng dẫn: TS. Trần Văn Hải Triều",
                 "Nhóm 4","Trương Minh Trí – 250201035","Nguyễn Dương Quốc Anh – 26848005",
                 "Lê Thị Thương – 26848218","Lê Anh Tuấn – 26848245",
                 "Thành phố Hồ Chí Minh, tháng 11 năm 2026"]:
        paragraph = doc.add_paragraph(line)
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    for start in range(0, len(sections), 30):
        stop = min(start + 30, len(sections))
        doc.add_page_break()
        doc.add_paragraph("Mục lục" if not start else "Mục lục tiếp theo",style="Title")
        for i in range(start,stop):
            title = sections[i][0]
            paragraph = doc.add_paragraph()
            fmt = paragraph.paragraph_format
            fmt.space_after = Pt(2)
            fmt.left_indent = Inches(.25 if section_heading(title)==2 else 0)
            fmt.tab_stops.add_tab_stop(Inches(6.45),WD_TAB_ALIGNMENT.RIGHT,WD_TAB_LEADER.DOTS)
            link = element("hyperlink",anchor=f"sec{i}")
            run = element("r")
            label = element("t")
            label.text = title
            run.append(label)
            link.append(run)
            paragraph._p.append(link)
            paragraph.add_run("\t")
            field(paragraph,f"PAGEREF sec{i}",page_map.get(title,""))
    diagram_no = 0
    wide = False
    for i,(title,*lines) in enumerate(sections):
        model = lines[-1] in {"@DETAIL_ERD", "@DETAIL_CLASS"}
        section_changed = model != wide
        if section_changed:
            layout = doc.add_section(WD_SECTION_START.NEW_PAGE)
            layout.page_width = Inches(16.54 if model else 8.27)
            layout.orientation = 1 if model else 0
            layout.different_first_page_header_footer = False
            wide = model
        heading = doc.add_heading(title,section_heading(title))
        heading.paragraph_format.page_break_before = (
            i == 0 or (lines[-1].startswith("@FEATURE_") and not section_changed)
            or title.startswith(("6.16.", "6.17.", "7. ", "8. ", "Tài liệu tham khảo"))
        )
        heading._p.insert(1,element("bookmarkStart",id=i+1,name=f"sec{i}"))
        heading._p.append(element("bookmarkEnd",id=i+1))
        rows = []
        for line in [*lines,""]:
            if " | " in line:
                rows.append(line.split(" | ",1))
                continue
            if rows:
                if title.split(" ", 1)[0] in tabular:
                    table(doc,[["Nội dung","Áp dụng trong Home Farm"],*rows])
                else:
                    for start in range(0, len(rows), 2):
                        paragraph = doc.add_paragraph()
                        for index, (label, value) in enumerate(rows[start:start+2]):
                            if index:
                                paragraph.add_run(" ")
                            paragraph.add_run(label + ". ").bold = True
                            paragraph.add_run(value.rstrip(".") + ".")
                rows = []
            if line in ("@FINANCE","@SENSITIVITY"):
                flow = financial_content() if line == "@FINANCE" else sensitivity_content()
                for item in flow:
                    if isinstance(item,Paragraph):
                        doc.add_paragraph(item.getPlainText())
                    elif isinstance(item,Table):
                        table(doc,[[value.getPlainText() for value in row] for row in item._cellvalues],
                              [.29,.142,.142,.142,.142,.142] if line == "@FINANCE" else [.13,.37,.16,.17,.17])
            elif line == "@REFERENCES":
                for reference in REFERENCES:
                    paragraph = doc.add_paragraph()
                    paragraph.paragraph_format.space_after = Pt(5)
                    paragraph.paragraph_format.line_spacing = 1.08
                    paragraph.add_run(reference).font.size = Pt(11)
            elif line in ("@DETAIL_ERD", "@DETAIL_CLASS"):
                uml = line == "@DETAIL_CLASS"
                records = {name: definition for group in MODELS for name, definition in group.items()}
                model_picture(doc,records,1,uml,combined=True)
            elif line.startswith("@FEATURE_"):
                data = FEATURES[int(line.removeprefix("@FEATURE_"))]
                code, name, _, _, pre, _, _, post, _, _ = data
                primary, secondary, trigger, steps, alternatives, rules, quality = USE_CASE_SPECS[code]
                priority = "Nên có trong giai đoạn mở rộng" if code in {"F05", "F09", "F10"} else "Phải có cho luồng nghiệp vụ"
                phase = {
                    "F05": "Thiết kế thử nghiệm IoT và AI",
                    "F09": "Thiết kế nghiệp vụ đối soát và giải ngân",
                    "F10": "OCOP thuộc phạm vi đề xuất",
                }.get(code, "Đặc tả nghiệp vụ")
                table(doc, [
                    ["Trường đặc tả", f"{code} · {name}"],
                    ["Tác nhân chính", primary],
                    ["Tác nhân phối hợp", ", ".join(secondary) if secondary else "—"],
                    ["Mô tả và kích hoạt", trigger],
                    ["Ưu tiên", priority],
                    ["Trạng thái đặc tả", f"Chi tiết cao. {phase}."],
                    ["Điều kiện trước", pre],
                    ["Điều kiện sau", post],
                    ["Luồng chính", "\n".join(f"{n}. {step}" for n, step in enumerate(steps,1))],
                    ["Luồng thay thế", "\n".join(alternatives)],
                    ["Quy tắc nghiệp vụ", "\n".join(f"B{n}. {rule}" for n, rule in enumerate(rules,1))],
                    ["Yêu cầu phi chức năng", "\n".join(f"NF{n}. {rule}" for n, rule in enumerate(quality,1))],
                    ["Tiêu chí nghiệm thu", DEMO_RULES[code][3]],
                ], [.24,.76], spec=True)
                caption = doc.add_paragraph(f"Bảng 6.{int(code[1:])}. Đặc tả Use Case {name}", "Caption")
                caption.alignment = WD_ALIGN_PARAGRAPH.CENTER
                doc.add_page_break()
                diagram_heading = doc.add_heading(f"Sơ đồ của {code}",3)
                diagram_heading.paragraph_format.keep_with_next = True
                use_case(doc,data,width=6.0)
                activity(doc,data,width=5.75)
                sequence(doc,data,width=5.75)
            elif line.startswith("@"):
                diagram_no += 1
                figure(doc,line[1:],diagram_no)
            elif line:
                doc.add_paragraph(line)
    OUTPUT.parent.mkdir(parents=True,exist_ok=True)
    doc.save(OUTPUT)


if __name__ == "__main__":
    build()
