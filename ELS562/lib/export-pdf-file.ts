import type { ExportDocument, ExportCell, ExportSection } from "@/lib/export-documents";

const text = (value: ExportCell) => String(value ?? "").replace(/[–—]/g, "-").replace(/•/g, " | ").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim();

/** Build a real PDF locally; crew contact details never leave the browser. */
export async function createExportPdf(document: ExportDocument, logo?: string): Promise<Blob> {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const wide = document.layout === "wide-table" || document.sections.some(section => (section.columns?.length || 0) >= 6);
  const pdf = new jsPDF({ orientation: document.pdfOrientation || (wide ? "landscape" : "portrait"), unit: "pt", format: "letter", compress: true });
  pdf.setProperties({ title: document.title, author: "Emanuel Labor Services" });
  const margin = 30, width = pdf.internal.pageSize.getWidth(), height = pdf.internal.pageSize.getHeight();
  let y = margin;
  const ensureSpace = (needed: number) => { if (y + needed > height - margin - 15) { pdf.addPage(); y = margin; } };
  function write(value: ExportCell, size = 10, bold = false, availableWidth = width - margin * 2) {
    pdf.setFont("helvetica", bold ? "bold" : "normal"); pdf.setFontSize(size); pdf.setTextColor(15, 42, 49);
    const lines = pdf.splitTextToSize(text(value), availableWidth) as string[];
    for (const line of lines) { ensureSpace(size * 1.4); pdf.text(line, margin, y + size); y += size * 1.4; }
  }
  function drawDayDivider(section: ExportSection) {
    const center = width / 2, usable = width - margin * 2;
    pdf.setTextColor(15,42,49);
    if (logo && document.showLogo !== false) pdf.addImage(logo,"PNG",width-margin-100,margin,100,27);
    pdf.setFont("helvetica","bold");pdf.setFontSize(14);pdf.text("DAILY LABOR",center,height*.09,{align:"center"});
    let size=34, lines:string[]=[];
    do {pdf.setFontSize(size);lines=pdf.splitTextToSize(text(section.heading),usable) as string[];if(lines.length<=3)break;size-=1;} while(size>8);
    pdf.text(lines,center,height*.16,{align:"center",lineHeightFactor:1.15});
    const date=text(section.subheading).replace(/^LABOR\s*-\s*/i,"");
    pdf.setFontSize(26);pdf.text(date,center,height*.31,{align:"center",maxWidth:usable});
    pdf.setDrawColor(90,105,110);pdf.line(margin,height*.345,width-margin,height*.345);
    const paragraphs=(section.paragraphs||[]).map(text);
    pdf.setFontSize(20);pdf.text(paragraphs[0]||"",center,height*.39,{align:"center"});
    pdf.setFontSize(16);pdf.text(paragraphs[1]||"",center,height*.43,{align:"center"});
    pdf.setFontSize(14);pdf.text(`Onsite replacements: ${section.onsiteReplacementCount || 0}`,center,height*.46,{align:"center"});
    pdf.setFont("helvetica","normal");pdf.setFontSize(10);pdf.text(paragraphs[2]||"",center,height*.485,{align:"center"});
    pdf.setFont("helvetica","bold");pdf.setFontSize(13);pdf.text("CALL TIMES / CREW COUNTS",center,height*.505,{align:"center"});
    const times=paragraphs.slice(4,-1),rows=Math.max(1,times.length);
    const timeSize=Math.min(14,height*.135/rows/1.3);
    pdf.setFont("helvetica","normal");pdf.setFontSize(timeSize);
    times.forEach((value,index)=>pdf.text(value,margin,height*.54+index*timeSize*1.3,{align:"left"}));
    pdf.setFontSize(8);pdf.text(pdf.splitTextToSize(paragraphs.at(-1)||"",usable),margin,height*.70);
    autoTable(pdf,{startY:height*.75,margin:{left:margin,right:margin,top:margin,bottom:margin},head:[section.columns||[]],body:(section.rows||[]).map(row=>row.map(text)),theme:"grid",styles:{fontSize:9,cellPadding:4,minCellHeight:height*.024,textColor:[15,42,49]},headStyles:{fillColor:[237,243,245],textColor:[15,42,49]}});
    y=height-margin-15;
  }
  if (!document.sections[0]?.dayDivider) {
  const logoWidth = 135, logoHeight = logoWidth * 231 / 857;
  if (logo && document.showLogo !== false) pdf.addImage(logo, "PNG", width - margin - logoWidth, y, logoWidth, logoHeight);
  write(document.title, 15, true, logo && document.showLogo !== false ? width - margin * 2 - logoWidth - 15 : width - margin * 2);
  if (document.subtitle) write(document.subtitle, 9, false, width - margin * 2 - (logo ? logoWidth + 15 : 0));
  y = Math.max(y, margin + (logo && document.showLogo !== false ? logoHeight : 0)) + 10;
  if (document.meta?.length) {
    autoTable(pdf, { startY: y, margin: { left: margin, right: margin, bottom: margin + 15 }, theme: "plain", body: document.meta.filter(([, value]) => text(value)).map(([label, value]) => [label, text(value)]), styles: { fontSize: 9, cellPadding: 3, overflow: "linebreak" }, columnStyles: { 0: { cellWidth: 95, fontStyle: "bold" } } });
    y = (pdf as typeof pdf & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 12;
  }
  }
  for (const [sectionIndex, section] of document.sections.entries()) {
    if (sectionIndex > 0 && (section.pageBreakBefore || document.sections[sectionIndex - 1].pageBreakAfter)) {pdf.addPage();y=margin;}
    if (section.dayDivider) {drawDayDivider(section);continue;}
    ensureSpace(65);
    if (section.heading) write(section.heading, section.dayDivider ? 20 : 12, true);
    if (section.subheading) write(section.subheading, section.dayDivider ? 16 : 9);
    for (const paragraph of section.paragraphs || []) { write(paragraph, section.dayDivider ? 13 : 10); y += 5; }
    if (section.columns?.length) {
      const columnStyles = document.pdfOrientation === "portrait" ? Object.fromEntries(section.columns.map((column, index) => {
        const weight = (name: string) => /date|time/i.test(name) ? 1.8 : /name|notes|email/i.test(name) ? 1.4 : /area|subgroup/i.test(name) ? 1.3 : /contact|phone/i.test(name) ? 1.2 : 1;
        const total = section.columns!.reduce((sum, name) => sum + weight(name), 0);
        return [index, { cellWidth: (width - margin * 2) * weight(column) / total }];
      })) : {};
      autoTable(pdf, {
        columnStyles,
        startY: y + 5, margin: { left: margin, right: margin, top: margin, bottom: margin + 15 },
        head: [section.columns.map(text)], body: section.rows?.length ? section.rows.map((row,rowIndex) => section.rowKinds?.[rowIndex] === "location-divider" ? [{content:text(row[0]),colSpan:section.columns!.length}] : section.columns!.map((_, index) => text(row[index]))) : [[{ content: "No rows found.", colSpan: section.columns.length }]],
        theme: "grid", showHead: "everyPage", rowPageBreak: "avoid",
        styles: { fontSize: 8, cellPadding: 5, overflow: "linebreak", lineColor: [215, 224, 228], lineWidth: 0.4, valign: "top", textColor: [15, 42, 49] },
        headStyles: { fillColor: [237, 243, 245], textColor: [15, 42, 49], fontStyle: "bold" },
        didParseCell(data) {
          if (data.section !== "body") return;
          const kind = section.rowKinds?.[data.row.index];
          const color = section.rowColors?.[data.row.index];
          if (color && /^#[0-9a-f]{6}$/i.test(color)) data.cell.styles.fillColor = [1,3,5].map(index=>parseInt(color.slice(index,index+2),16)) as [number,number,number];
          if (kind && kind !== "data" && kind !== "spacer") { data.cell.styles.fillColor = [237, 243, 245]; data.cell.styles.fontStyle = "bold"; }
        },
      });
      y = (pdf as typeof pdf & { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 16;
    } else y += 12;
  }
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) { pdf.setPage(page); pdf.setFontSize(8); pdf.setTextColor(90, 105, 110); pdf.text(`Emanuel Labor Services | ${page} / ${pages}`, margin, height - 18); }
  return pdf.output("blob");
}
