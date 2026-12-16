import { jsPDF } from 'jspdf';

export interface GstPdfSection {
  title: string;
  headers: string[];
  rows: Array<Array<string | number>>;
}

export function generateGstReportPdfBuffer(params: {
  title: string;
  subtitle?: string;
  businessName: string;
  gstin?: string;
  periodLabel: string;
  sections: GstPdfSection[];
  disclaimer?: string;
}): Buffer {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;
  let y = 44;

  const ensurePage = (needed = 24) => {
    if (y + needed > pageHeight - 44) {
      doc.addPage();
      y = 44;
    }
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(params.title, margin, y);
  y += 18;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `${params.businessName}${params.gstin ? ` | GSTIN: ${params.gstin}` : ''} | Period: ${params.periodLabel}`,
    margin,
    y
  );
  y += 14;

  if (params.subtitle) {
    doc.text(params.subtitle, margin, y);
    y += 14;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(
    params.disclaimer ||
      'OFFLINE APPLICATION PREPARATION ONLY — NOT A GOVERNMENT PORTAL FILING OR OFFICIAL VERIFICATION.',
    margin,
    y
  );
  y += 16;

  for (const sec of params.sections) {
    ensurePage(48);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(sec.title, margin, y);
    y += 14;

    const colCount = Math.max(1, sec.headers.length);
    const colWidth = (pageWidth - margin * 2) / colCount;

    doc.setFontSize(8.5);
    doc.setFont('helvetica', 'bold');
    sec.headers.forEach((h, idx) => {
      doc.text(String(h).slice(0, 22), margin + idx * colWidth, y);
    });
    y += 12;

    doc.setFont('helvetica', 'normal');
    if (sec.rows.length === 0) {
      doc.text('No records in selected period.', margin, y);
      y += 16;
      continue;
    }

    for (const row of sec.rows) {
      ensurePage(16);
      row.forEach((cell, idx) => {
        doc.text(String(cell ?? '').slice(0, 26), margin + idx * colWidth, y);
      });
      y += 13;
    }
    y += 10;
  }

  const ab = doc.output('arraybuffer');
  return Buffer.from(ab);
}
