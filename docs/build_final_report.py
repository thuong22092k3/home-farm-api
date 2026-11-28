"""Render the Home Farm final report using ReportLab."""

from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak,
)

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT.parent / "output" / "pdf" / "Nhóm 4_project_final.pdf"
FONT_ROOT = Path("/System/Library/Fonts/Supplemental")
pdfmetrics.registerFont(TTFont("Arial", str(FONT_ROOT / "Arial.ttf")))
pdfmetrics.registerFont(TTFont("ArialBold", str(FONT_ROOT / "Arial Bold.ttf")))

GREEN = colors.HexColor("#173e32")
INK = colors.HexColor("#202d28")
MUTED = colors.HexColor("#4d645b")
LINE = colors.HexColor("#d0dcd5")
LIGHT = colors.HexColor("#eef4ef")
WIDTH = A4[0] - 112
styles = {
    "label": ParagraphStyle("label", fontName="ArialBold", fontSize=9,
                            leading=13, textColor=MUTED, spaceAfter=10),
    "heading": ParagraphStyle("heading", fontName="ArialBold", fontSize=22,
                              leading=28, textColor=GREEN, spaceAfter=19),
    "body": ParagraphStyle("body", fontName="Arial", fontSize=11.5, leading=18.5,
                           textColor=INK, spaceAfter=12),
    "cell": ParagraphStyle("cell", fontName="Arial", fontSize=10.2, leading=15,
                           textColor=INK, splitLongWords=True),
    "small": ParagraphStyle("small", fontName="Arial", fontSize=8.6, leading=12,
                            textColor=INK, splitLongWords=True),
    "th": ParagraphStyle("th", fontName="ArialBold", fontSize=10.2,
                         leading=14, textColor=colors.white),
    "cover": ParagraphStyle("cover", fontName="ArialBold", fontSize=29, leading=36,
                            alignment=TA_CENTER, textColor=GREEN, spaceAfter=19),
    "center": ParagraphStyle("center", fontName="Arial", fontSize=11, leading=18,
                             alignment=TA_CENTER, textColor=INK, spaceAfter=10),
}


def p(value, style="body"):
    return Paragraph(escape(str(value)), styles[style])


def table(headers, rows, widths):
    data = [[p(value, "th") for value in headers]]
    data += [[p(value, "cell") for value in row] for row in rows]
    result = Table(data, colWidths=[WIDTH * w for w in widths], repeatRows=1,
                   hAlign="LEFT")
    result.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), GREEN),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [LIGHT, colors.white]),
        ("LINEBELOW", (0, 0), (-1, -1), .45, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 8),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ("LEFTPADDING", (0, 0), (-1, -1), 8),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    return result


def forecast(volume=1, commission=.18, variable=.024):
    # Money in millions of VND. Counts are illustrative, not observed.
    accounts = [50, 180, 420, 700, 1000]
    acquisitions = [100, 300, 600, 900, 1200]
    fixed = [144, 180, 240, 312, 396]
    reserves = [5, 8, 12, 15, 20]
    result = []
    for n, new, overhead, reserve in zip(accounts, acquisitions, fixed, reserves):
        n, new = round(n * volume), round(new * volume)
        gmv = n * 12 * .3
        revenue = gmv * commission
        cost = n * 12 * variable
        acquisition = new * .09
        flow = revenue - cost - acquisition - overhead - reserve
        result.append([n, new, gmv, revenue, cost, acquisition, overhead, reserve, flow])
    return result


def npv(rows):
    return -30 + sum(row[-1] / 1.18 ** year for year, row in enumerate(rows, 1))


def money(number):
    return f"{number:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")


def financial_content():
    rows = forecast()
    titles = ["Hộ hoạt động bình quân", "Hộ mới trong năm", "GMV", "Doanh thu phí",
              "Biến phí", "Chi phí thu hút", "Định phí", "Tăng dự trữ",
              "Dòng tiền trước thuế"]
    columns = [[title, *(str(row[index]) if index < 2 else money(row[index])
                         for row in rows)] for index, title in enumerate(titles)]
    return [
        p("Bảng 7.1 dùng triệu đồng, trừ dòng số hộ. Dòng tiền năm 0 là -30 triệu đồng. "
          "Hộ bình quân và hộ mới là đầu vào riêng cho doanh thu và CAC, chưa phải mô hình "
          "cohort đã hiệu chỉnh. Không tính thuế, giá trị cuối kỳ hay thu hồi dự trữ."),
        table(["Chỉ tiêu", "Năm 1", "Năm 2", "Năm 3", "Năm 4", "Năm 5"],
              columns, [.29, .142, .142, .142, .142, .142]),
        Spacer(1, 14),
        p("GMV bằng hộ bình quân × 12 × 0,3 triệu. Doanh thu bằng GMV × 18%. "
          "Dòng tiền bằng doanh thu trừ biến phí, CAC, định phí và phần tăng dự trữ. "
          "Định phí tăng theo mức hỗ trợ và bảo trì giả định. Khoản tăng dự trữ là "
          "tiền dành để xử lý lệch thời điểm thu và chi, không phải chi phí lợi nhuận."),
        p(f"NPV trước thuế ở 18% là {money(npv(rows))} triệu đồng. Kịch bản cơ sở "
          "không hoàn vốn trong 5 năm. Tất cả dòng tiền cơ sở đều âm nên mô hình không "
          "có IRR hữu hạn trong miền tỷ lệ chiết khấu lớn hơn -100%."),
    ]


def sensitivity_content():
    cases = [
        ("Thấp", "Hộ -30%, phí 15%, biến phí 29.000", forecast(.7, .15, .029)),
        ("Cơ sở", "Hộ theo bảng, phí 18%, biến phí 24.000", forecast()),
        ("Cao", "Hộ +30%, phí 20%, biến phí 21.000", forecast(1.3, .20, .021)),
    ]
    entries = []
    for name, premise, rows in cases:
        cash, trough = -30, -30
        for row in rows:
            cash += row[-1]
            trough = min(trough, cash)
        entries.append([name, premise, money(npv(rows)), money(cash), money(-trough)])
    return [
        p("Ba kịch bản thay đổi đồng thời số hộ, take rate và biến phí, giữ định phí, "
          "CAC đơn vị và lịch tăng dự trữ như cơ sở. Đơn vị tài chính là triệu đồng. "
          "Đáy vốn đo cuối năm, chưa thay thế dự toán dòng tiền theo tuần."),
        table(["Kịch bản", "Giả định", "NPV 18%", "Tiền lũy kế", "Đáy vốn"],
              entries, [.13, .37, .16, .17, .17]),
        Spacer(1, 14),
        p("Nếu phí giảm 1 điểm phần trăm, ARPU giảm 3.000 đồng/hộ-tháng. Nếu biến phí "
          "tăng 5.000 đồng, biên đóng góp giảm tương ứng. Tác động của tăng lượng hộ "
          "không chỉ là tăng doanh thu vì CAC và biến phí cũng tăng."),
        p("Trước khi dùng mô hình để quyết định đầu tư, lập dòng tiền theo tháng dựa trên "
          "lịch thu, chuyển tiền nhà vườn và hoàn tiền. Bổ sung thuế và chi phí vốn sau "
          "khi xác định pháp nhân. Kiểm tra công suất cung và giữ chân trước khi tăng giả định hộ."),
    ]


REFERENCES = [
    "[1] Nhóm 4, “Nền tảng kết nối nông sản sạch và trải nghiệm trồng trọt số hóa,” báo cáo học phần IS6101.11.CH, UIT, 2026, tài liệu nội bộ.",
    "[2] Nhóm 4, “Proposal dự án: Nền tảng kết nối nông sản sạch và trải nghiệm trồng trọt số hóa,” proposal học phần IS6101.11.CH, UIT, 2026, tài liệu nội bộ.",
    "[3] K. Peffers, T. Tuunanen, M. A. Rothenberger và S. Chatterjee, “A Design Science Research Methodology for Information Systems Research,” J. Manage. Inf. Syst., vol. 24, no. 3, pp. 45–77, 2007, doi: 10.2753/MIS0742-1222240302.",
    "[4] A. Osterwalder và Y. Pigneur, Business Model Generation. Wiley, 2010, ISBN 9780470876411.",
    "[5] M. E. Porter, “The Five Competitive Forces That Shape Strategy,” Harvard Business Review, vol. 86, no. 1, pp. 78–93, 2008.",
    "[6] R. S. Kaplan và D. P. Norton, “The Balanced Scorecard—Measures That Drive Performance,” Harvard Business Review, vol. 70, no. 1, pp. 71–79, 1992.",
    "[7] Bộ Công Thương, “Cục Thương mại điện tử và Kinh tế số tổng kết công tác năm 2025 và triển khai nhiệm vụ năm 2026.” [Trực tuyến]. moit.gov.vn/tin-tuc/cuc-thuong-mai-dien-tu-va-kinh-te-so-tong-ket-cong-tac-nam-2025-va-trien-khai-nhiem-vu-nam-2026.html",
    "[8] Quốc hội, Luật Thương mại điện tử, số 122/2025/QH15. [Trực tuyến]. vanban.chinhphu.vn/?docid=216503&pageid=27160",
    "[9] Quốc hội, Luật Bảo vệ quyền lợi người tiêu dùng, số 19/2023/QH15. [Trực tuyến]. vanban.chinhphu.vn/?docid=208363&pageid=27160",
    "[10] Quốc hội, Luật Bảo vệ dữ liệu cá nhân, số 91/2025/QH15. [Trực tuyến]. vanban.chinhphu.vn/?docid=214590&pageid=27160",
    "[11] Chính phủ, Nghị định số 356/2025/NĐ-CP về thi hành Luật Bảo vệ dữ liệu cá nhân. [Trực tuyến]. vanban.chinhphu.vn/?docid=216387&pageid=27160",
    "[12] Quốc hội, Luật An toàn thực phẩm, số 55/2010/QH12. [Trực tuyến]. vanban.chinhphu.vn/?docid=96032&pageid=27160",
    "[13] MoMo Developers, “One-Time Payments” và “Payment Notification.” [Trực tuyến]. developers.momo.vn/v3/docs/payment/api/wallet/onetime/ và developers.momo.vn/v3/docs/payment/api/result-handling/notification/",
    "[14] Chính phủ, Nghị định số 248/2026/NĐ-CP quy định chi tiết một số điều của Luật Thương mại điện tử. [Trực tuyến]. vanban.chinhphu.vn/?docid=218747&pageid=27160",
    "[15] CrowdFarming, “How to adopt — everything you need to know.” [Trực tuyến]. support.crowdfarming.com/l/en/article/itoh9v24x8-how-to-adopt-everything-you-need-to-know",
    "[16] Chính phủ, Nghị quyết số 15/2026/NQ-CP về tạm ngưng hiệu lực văn bản hướng dẫn an toàn thực phẩm. [Trực tuyến]. vanban.chinhphu.vn/?docid=217667&pageid=27160",
]


def page_frame(canvas, doc):
    if doc.page == 1:
        return
    canvas.setStrokeColor(LINE)
    canvas.line(56, 45, A4[0] - 56, 45)
    canvas.setFillColor(MUTED)
    canvas.setFont("Arial", 9)
    canvas.drawString(56, 30, "HOME FARM  /  NHÓM 4  /  IS6101.11.CH")
    canvas.drawRightString(A4[0] - 56, 30, str(doc.page))


def build():
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    raw_sections = (ROOT / "final-report-content.txt").read_text().split("## ")[1:]
    sections = [section.strip().splitlines() for section in raw_sections]
    flow = [
        Spacer(1, 37),
        p("ĐẠI HỌC QUỐC GIA THÀNH PHỐ HỒ CHÍ MINH", "center"),
        p("TRƯỜNG ĐẠI HỌC CÔNG NGHỆ THÔNG TIN", "center"),
        Spacer(1, 42),
        p("BÁO CÁO CUỐI KỲ", "center"),
        p("Nền tảng kết nối nông sản sạch và trải nghiệm trồng trọt số hóa", "cover"),
        p("HOME FARM", "center"),
        p("Học phần Hệ kinh doanh điện tử · IS6101.11.CH", "center"),
        p("Giảng viên hướng dẫn · TS. Trần Văn Hải Triều", "center"),
        Spacer(1, 22),
        p("NHÓM 4", "center"),
        p("Trương Minh Trí · 250201035", "center"),
        p("Nguyễn Dương Quốc Anh · 26848005", "center"),
        p("Lê Thị Thương · 26848218", "center"),
        p("Lê Anh Tuấn · 26848245", "center"),
        Spacer(1, 28),
        p("Thành phố Hồ Chí Minh · Tháng 11 năm 2026", "center"),
        PageBreak(),
        p("Mục lục", "heading"),
    ]
    toc = [[p(section[0], "small"), p(i, "small")] for i, section in enumerate(sections, 3)]
    split = (len(toc) + 1) // 2
    toc_rows = [left + right for left, right in zip(toc[:split], toc[split:])]
    if len(toc) % 2:
        toc_rows.append(toc[split - 1] + ["", ""])
    toc_table = Table(toc_rows, colWidths=[WIDTH * .44, WIDTH * .06] * 2)
    toc_table.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ROWBACKGROUNDS", (0, 0), (-1, -1), [LIGHT, colors.white]),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    flow.append(toc_table)
    for title, *lines in sections:
        flow.extend([PageBreak(), p("BÁO CÁO CUỐI KỲ  /  HOME FARM", "label"), p(title, "heading")])
        rows = []
        for line in [*lines, ""]:
            if " | " in line:
                rows.append(line.split(" | ", 1))
                continue
            if rows:
                flow.extend([table(["Nội dung", "Áp dụng trong Home Farm"], rows, [.34, .66]), Spacer(1, 13)])
                rows = []
            if line == "@FINANCE":
                flow.extend(financial_content())
            elif line == "@SENSITIVITY":
                flow.extend(sensitivity_content())
            elif line == "@REFERENCES":
                for ref in REFERENCES:
                    flow.extend([p(ref, "small"), Spacer(1, 8)])
            elif line:
                flow.append(p(line))
    doc = SimpleDocTemplate(str(OUTPUT), pagesize=A4, leftMargin=50, rightMargin=50,
                            topMargin=51, bottomMargin=60, title="Home Farm – Báo cáo cuối kỳ",
                            author="Nhóm 4 · IS6101.11.CH")
    doc.build(flow, onFirstPage=page_frame, onLaterPages=page_frame)


if __name__ == "__main__":
    build()
