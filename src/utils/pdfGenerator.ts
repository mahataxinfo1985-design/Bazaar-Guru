import { jsPDF } from 'jspdf';
import { Invoice, BusinessProfile, Party } from '../types';
import { NotoSansRegular, NotoSansBold } from './fonts';
import { resolveGstState } from '../services/gst/gstConstants';
import {
  InvoiceTheme,
  hasConfiguredBankDetails,
  buildUpiPaymentUri,
  generateUpiQrDataUrl,
} from './upiQr';

// Node-only patch to intercept jsPDF save and write to public/ directory for testing
if (typeof window === 'undefined') {
  eval('import("fs")')
    .then((fs: any) => {
      eval('import("path")').then((path: any) => {
        (jsPDF.API as any).save = function (filename: string) {
          const buffer = this.output('arraybuffer');
          const destPath = path.join(process.cwd(), 'public', filename);
          fs.writeFileSync(destPath, Buffer.from(buffer));
          console.log(`Node-saved PDF: ${destPath}`);
          return this;
        };
      });
    })
    .catch((err: any) => {
      console.error('Failed to apply Node PDF save patch:', err);
    });
}

const getFormatFromBase64 = (base64: string): string => {
  const match = base64.match(/^data:image\/([a-zA-Z0-9+]+);base64,/);
  if (match) {
    const fmt = match[1].toUpperCase();
    if (fmt === 'JPG') return 'JPEG';
    if (fmt === 'WEBP' || fmt === 'PNG' || fmt === 'JPEG') return fmt;
  }
  return 'PNG';
};

interface ThemePalette {
  headerFill?: [number, number, number];
  headerText: [number, number, number];
  headerSubText: [number, number, number];
  badgeFill?: [number, number, number];
  badgeBorder?: [number, number, number];
  badgeText: [number, number, number];
  primary: [number, number, number];
  secondary: [number, number, number];
  cardFill: [number, number, number];
  cardBorder: [number, number, number];
  tableHeaderFill: [number, number, number];
  tableHeaderText: [number, number, number];
  totalFill: [number, number, number];
  totalText: [number, number, number];
  accentRule: [number, number, number];
  fontFamily: string;
}

function getThemePalette(theme: InvoiceTheme): ThemePalette {
  switch (theme) {
    case 'modern':
      return {
        headerFill: [20, 104, 159], // #14689F matching Preview gradient base
        headerText: [255, 255, 255],
        headerSubText: [219, 234, 254],
        badgeFill: [31, 134, 204], // #1F86CC
        badgeText: [255, 255, 255],
        primary: [20, 104, 159],
        secondary: [62, 83, 104],
        cardFill: [240, 248, 253], // #F0F8FD
        cardBorder: [212, 235, 250], // #D4EBFA
        tableHeaderFill: [234, 245, 253], // #EAF5FD
        tableHeaderText: [20, 104, 159],
        totalFill: [234, 245, 253],
        totalText: [20, 104, 159],
        accentRule: [31, 134, 204],
        fontFamily: 'NotoSans',
      };
    case 'bold':
      return {
        headerFill: [18, 38, 58], // #12263A
        headerText: [255, 255, 255],
        headerSubText: [219, 234, 254],
        badgeFill: [224, 119, 26], // #E0771A
        badgeText: [255, 255, 255],
        primary: [18, 38, 58],
        secondary: [62, 83, 104],
        cardFill: [255, 251, 243], // #FFFBF3
        cardBorder: [232, 223, 207], // #E8DFCF
        tableHeaderFill: [18, 38, 58],
        tableHeaderText: [255, 255, 255],
        totalFill: [255, 243, 220], // #FFF3DC
        totalText: [184, 93, 15], // #B85D0F
        accentRule: [224, 119, 26],
        fontFamily: 'NotoSans',
      };
    case 'elegant':
      return {
        headerText: [59, 7, 100], // purple-950
        headerSubText: [107, 33, 168],
        badgeBorder: [88, 28, 135],
        badgeText: [88, 28, 135],
        primary: [88, 28, 135], // #581C87
        secondary: [107, 114, 128],
        cardFill: [250, 245, 255], // #FAF5FF
        cardBorder: [233, 213, 255], // purple-200
        tableHeaderFill: [250, 245, 255],
        tableHeaderText: [59, 7, 100],
        totalFill: [250, 245, 255],
        totalText: [59, 7, 100],
        accentRule: [88, 28, 135],
        fontFamily: 'NotoSans',
      };
    case 'monochrome':
      return {
        headerText: [0, 0, 0],
        headerSubText: [55, 65, 81],
        badgeBorder: [0, 0, 0],
        badgeText: [0, 0, 0],
        primary: [0, 0, 0],
        secondary: [75, 85, 99],
        cardFill: [255, 255, 255],
        cardBorder: [0, 0, 0],
        tableHeaderFill: [244, 244, 245],
        tableHeaderText: [0, 0, 0],
        totalFill: [244, 244, 245],
        totalText: [0, 0, 0],
        accentRule: [0, 0, 0],
        fontFamily: 'NotoSans',
      };
    case 'classic':
    default:
      return {
        headerText: [18, 38, 58],
        headerSubText: [62, 83, 104],
        badgeText: [20, 104, 159],
        primary: [20, 104, 159],
        secondary: [71, 85, 105],
        cardFill: [248, 250, 252], // #F8FAFC
        cardBorder: [226, 232, 240], // slate-200
        tableHeaderFill: [241, 245, 249],
        tableHeaderText: [51, 65, 85],
        totalFill: [241, 245, 249],
        totalText: [18, 38, 58],
        accentRule: [203, 213, 225],
        fontFamily: 'NotoSans',
      };
  }
}

/**
 * Generates a GST-compliant tax invoice PDF matching the preview color themes,
 * embedded business logo, authorized signature, conditional bank details, and offline UPI QR code.
 */
export async function generateInvoicePDF(
  invoice: Invoice,
  business: BusinessProfile,
  party: Party,
  theme: InvoiceTheme = 'classic',
  precomputedQrDataUrl?: string | null,
  options?: { copyMark?: string }
): Promise<void> {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: theme === 'compact' ? [80, 260] : 'a4',
  });

  // Register Noto Sans custom font to support ₹ symbol cleanly across all themes
  doc.addFileToVFS('NotoSans-Regular.ttf', NotoSansRegular);
  doc.addFileToVFS('NotoSans-Bold.ttf', NotoSansBold);
  doc.addFont('NotoSans-Regular.ttf', 'NotoSans', 'normal');
  doc.addFont('NotoSans-Bold.ttf', 'NotoSans', 'bold');

  const upiUri = buildUpiPaymentUri(business, invoice);
  const qrDataUrl =
    precomputedQrDataUrl || (await generateUpiQrDataUrl(upiUri));

  if (theme === 'compact') {
    generateThermalPDF(doc, invoice, business, party, qrDataUrl);
    return;
  }

  const palette = getThemePalette(theme);
  const leftMargin = 14;
  const rightMargin = 196;
  const tableWidth = rightMargin - leftMargin; // 182mm

  const drawDivider = (yPos: number, rgb: [number, number, number] = [226, 232, 240], width = 0.35) => {
    doc.setDrawColor(rgb[0], rgb[1], rgb[2]);
    doc.setLineWidth(width);
    doc.line(leftMargin, yPos, rightMargin, yPos);
  };

  let y = 14;

  // ------------------------------------------------------------------
  // 1. HEADER SECTION (Matches Preview themes cleanly)
  // ------------------------------------------------------------------
  const addrLines = business.address ? doc.splitTextToSize(business.address, business.logoUrl ? 84 : 106) : [];
  const leftTextStart = business.logoUrl ? leftMargin + 25 : leftMargin;

  if (palette.headerFill) {
    // Full-bleed themed header banner (Modern Blue / Bold Navy) matching Preview
    const headerHeight = Math.max(32, 18 + addrLines.length * 3.8);
    doc.setFillColor(palette.headerFill[0], palette.headerFill[1], palette.headerFill[2]);
    doc.rect(0, 0, 210, headerHeight + 8, 'F');

    let headerY = 11;

    if (business.logoUrl) {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(leftMargin, headerY - 1, 21, 16, 1.5, 1.5, 'F');
      try {
        doc.addImage(business.logoUrl, getFormatFromBase64(business.logoUrl), leftMargin + 1, headerY, 19, 14);
      } catch {
        // ignore unsupported image
      }
    }

    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(14);
    doc.setTextColor(palette.headerText[0], palette.headerText[1], palette.headerText[2]);
    doc.text(business.name || 'Business', leftTextStart, headerY + 3.5);

    let infoY = headerY + 8;
    doc.setFont(palette.fontFamily, 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(palette.headerSubText[0], palette.headerSubText[1], palette.headerSubText[2]);
    if (addrLines.length > 0) {
      doc.text(addrLines, leftTextStart, infoY);
      infoY += addrLines.length * 3.6;
    }

    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(8);
    doc.setTextColor(palette.headerText[0], palette.headerText[1], palette.headerText[2]);
    doc.text(`GSTIN: ${business.gstin || 'Unregistered'}`, leftTextStart, infoY + 0.5);

    doc.setFont(palette.fontFamily, 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(palette.headerSubText[0], palette.headerSubText[1], palette.headerSubText[2]);
    const contactLine = [
      business.phone ? `Phone: ${business.phone}` : '',
      business.email ? `Email: ${business.email}` : '',
    ]
      .filter(Boolean)
      .join('  |  ');
    if (contactLine) {
      doc.text(contactLine, leftTextStart, infoY + 4.5);
    }

    // Right side Invoice Type badge + number + dates
    const invTypeUpper = invoice.type.toUpperCase();
    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(10);
    const badgeW = Math.max(doc.getTextWidth(invTypeUpper) + 10, 34);
    const bf = palette.badgeFill || [31, 134, 204];
    doc.setFillColor(bf[0], bf[1], bf[2]);
    doc.roundedRect(rightMargin - badgeW, headerY - 2, badgeW, 7.5, 1.5, 1.5, 'F');
    doc.setTextColor(palette.badgeText[0], palette.badgeText[1], palette.badgeText[2]);
    doc.text(invTypeUpper, rightMargin - badgeW / 2, headerY + 3.1, { align: 'center' });

    doc.setFontSize(10);
    doc.setTextColor(palette.headerText[0], palette.headerText[1], palette.headerText[2]);
    doc.text(invoice.invoiceNumber, rightMargin, headerY + 10.5, { align: 'right' });

    doc.setFont(palette.fontFamily, 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(palette.headerSubText[0], palette.headerSubText[1], palette.headerSubText[2]);
    doc.text(`Date: ${invoice.date}`, rightMargin, headerY + 14.8, { align: 'right' });
    doc.text(`Due: ${invoice.dueDate}`, rightMargin, headerY + 18.6, { align: 'right' });
    if (invoice.poNumber || invoice.referenceNumber) {
      doc.text(`Ref/PO: ${invoice.poNumber || invoice.referenceNumber}`, rightMargin, headerY + 22.4, {
        align: 'right',
      });
    }

    y = Math.max(headerHeight + 14, headerY + 28);
  } else {
    // Classic / Elegant / Monochrome white header matching Preview
    const headerStartY = y;
    if (business.logoUrl) {
      try {
        doc.addImage(business.logoUrl, getFormatFromBase64(business.logoUrl), leftMargin, headerStartY - 1, 21, 15);
      } catch {
        // safe fallback
      }
    }

    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(14);
    doc.setTextColor(palette.headerText[0], palette.headerText[1], palette.headerText[2]);
    doc.text(business.name || 'Business', leftTextStart, headerStartY + 3.5);

    let infoY = headerStartY + 8;
    doc.setFont(palette.fontFamily, 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(palette.headerSubText[0], palette.headerSubText[1], palette.headerSubText[2]);
    if (addrLines.length > 0) {
      doc.text(addrLines, leftTextStart, infoY);
      infoY += addrLines.length * 3.5;
    }
    doc.setFont(palette.fontFamily, 'bold');
    doc.setTextColor(palette.headerText[0], palette.headerText[1], palette.headerText[2]);
    doc.text(`GSTIN: ${business.gstin || 'Unregistered'}`, leftTextStart, infoY + 0.5);

    doc.setFont(palette.fontFamily, 'normal');
    doc.setTextColor(palette.headerSubText[0], palette.headerSubText[1], palette.headerSubText[2]);
    const contactLine = [
      business.phone ? `Phone: ${business.phone}` : '',
      business.email ? `Email: ${business.email}` : '',
    ]
      .filter(Boolean)
      .join('  |  ');
    if (contactLine) {
      doc.text(contactLine, leftTextStart, infoY + 4.3);
    }

    // Right side Invoice title & metadata
    const invTypeUpper = invoice.type.toUpperCase();
    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(10.5);
    if (palette.badgeBorder) {
      const badgeW = Math.max(doc.getTextWidth(invTypeUpper) + 8, 32);
      doc.setDrawColor(palette.badgeBorder[0], palette.badgeBorder[1], palette.badgeBorder[2]);
      doc.setLineWidth(0.45);
      doc.rect(rightMargin - badgeW, headerStartY - 2, badgeW, 7);
      doc.setTextColor(palette.badgeText[0], palette.badgeText[1], palette.badgeText[2]);
      doc.text(invTypeUpper, rightMargin - badgeW / 2, headerStartY + 2.8, { align: 'center' });
    } else {
      doc.setTextColor(palette.badgeText[0], palette.badgeText[1], palette.badgeText[2]);
      doc.text(invTypeUpper, rightMargin, headerStartY + 3, { align: 'right' });
    }

    doc.setFontSize(9.5);
    doc.setTextColor(palette.headerText[0], palette.headerText[1], palette.headerText[2]);
    doc.text(invoice.invoiceNumber, rightMargin, headerStartY + 9.5, { align: 'right' });

    doc.setFont(palette.fontFamily, 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(palette.headerSubText[0], palette.headerSubText[1], palette.headerSubText[2]);
    doc.text(`Date: ${invoice.date}`, rightMargin, headerStartY + 13.8, { align: 'right' });
    doc.text(`Due: ${invoice.dueDate}`, rightMargin, headerStartY + 17.5, { align: 'right' });
    if (invoice.poNumber || invoice.referenceNumber) {
      doc.text(`Ref/PO: ${invoice.poNumber || invoice.referenceNumber}`, rightMargin, headerStartY + 21.2, {
        align: 'right',
      });
    }

    y = Math.max(infoY + 8, headerStartY + 24);
    if (theme === 'elegant') {
      drawDivider(y, palette.accentRule, 0.7);
      drawDivider(y + 1.2, palette.accentRule, 0.35);
      y += 6;
    } else if (theme === 'monochrome') {
      drawDivider(y, palette.accentRule, 0.65);
      y += 5;
    } else {
      drawDivider(y, [203, 213, 225], 0.35);
      y += 5;
    }
  }

  if (invoice.status === 'Cancelled') {
    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(11);
    doc.setTextColor(220, 38, 38);
    doc.text(
      `CANCELLED${invoice.cancelReason ? ` — ${invoice.cancelReason}` : ''}`,
      leftMargin,
      y
    );
    y += 5.5;
  }

  // ------------------------------------------------------------------
  // 2. BILL TO & SHIP TO CARDS (Styled matching Preview)
  // ------------------------------------------------------------------
  const hasShipTo = Boolean(party.shippingAddress && party.shippingAddress.trim());
  const boxW = hasShipTo ? (tableWidth - 4) / 2 : tableWidth;

  const billAddrSplit = doc.splitTextToSize(party.billingAddress || '-', boxW - 8);
  const shipAddrSplit = hasShipTo ? doc.splitTextToSize(party.shippingAddress!, boxW - 8) : [];
  const partyCardHeight = Math.max(
    22 + billAddrSplit.length * 3.4,
    hasShipTo ? 16 + shipAddrSplit.length * 3.4 : 24
  );

  // Draw Bill To Box
  doc.setFillColor(palette.cardFill[0], palette.cardFill[1], palette.cardFill[2]);
  doc.setDrawColor(palette.cardBorder[0], palette.cardBorder[1], palette.cardBorder[2]);
  doc.setLineWidth(0.35);
  if (theme === 'monochrome') {
    doc.rect(leftMargin, y, boxW, partyCardHeight, 'FD');
  } else {
    doc.roundedRect(leftMargin, y, boxW, partyCardHeight, 2, 2, 'FD');
  }
  if (theme === 'bold') {
    doc.setFillColor(palette.accentRule[0], palette.accentRule[1], palette.accentRule[2]);
    doc.rect(leftMargin, y, 1.4, partyCardHeight, 'F');
  }

  let cardY = y + 5;
  doc.setFont(palette.fontFamily, 'bold');
  doc.setFontSize(7.2);
  doc.setTextColor(palette.primary[0], palette.primary[1], palette.primary[2]);
  doc.text('BILL TO (RECIPIENT)', leftMargin + 4, cardY);

  cardY += 4.5;
  doc.setFontSize(9);
  doc.setTextColor(18, 38, 58);
  doc.text(party.name || 'Party', leftMargin + 4, cardY);

  cardY += 4;
  doc.setFont(palette.fontFamily, 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(62, 83, 104);
  doc.text(`GSTIN: ${party.gstin || 'Unregistered / Consumer'}`, leftMargin + 4, cardY);

  cardY += 3.6;
  const posRes = resolveGstState(
    invoice.placeOfSupplyCode || invoice.placeOfSupplyState || invoice.placeOfSupply || party.state,
    invoice.billedGstinSnapshot || party.gstin
  );
  const posStr = posRes ? `${posRes.code} - ${posRes.name}` : (party.state || business.state || '-');
  const rcmLabel = invoice.isReverseCharge || invoice.reverseChargeApplicable ? 'Yes' : 'No';
  const copyLabel = options?.copyMark || 'ORIGINAL FOR RECIPIENT';
  const partyContact = [
    party.phone ? `Phone: ${party.phone}` : '',
    `POS: ${posStr}`,
    `RCM: ${rcmLabel}`,
  ]
    .filter(Boolean)
    .join('  |  ');
  if (partyContact) {
    doc.text(partyContact, leftMargin + 4, cardY);
    cardY += 3.6;
  }
  doc.text(billAddrSplit, leftMargin + 4, cardY);
  doc.setFontSize(6.8);
  doc.text(copyLabel, rightMargin, y - 1.5, { align: 'right' });

  // Draw Ship To Box if present
  if (hasShipTo) {
    const shipX = leftMargin + boxW + 4;
    doc.setFillColor(palette.cardFill[0], palette.cardFill[1], palette.cardFill[2]);
    doc.setDrawColor(palette.cardBorder[0], palette.cardBorder[1], palette.cardBorder[2]);
    if (theme === 'monochrome') {
      doc.rect(shipX, y, boxW, partyCardHeight, 'FD');
    } else {
      doc.roundedRect(shipX, y, boxW, partyCardHeight, 2, 2, 'FD');
    }
    let shipY = y + 5;
    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(palette.primary[0], palette.primary[1], palette.primary[2]);
    doc.text('SHIP TO (DELIVERY)', shipX + 4, shipY);

    shipY += 4.5;
    doc.setFontSize(9);
    doc.setTextColor(18, 38, 58);
    doc.text(party.name || 'Party', shipX + 4, shipY);

    shipY += 4.2;
    doc.setFont(palette.fontFamily, 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(62, 83, 104);
    doc.text(shipAddrSplit, shipX + 4, shipY);
  }

  y += partyCardHeight + 6;

  // ------------------------------------------------------------------
  // 3. LINE ITEMS TABLE
  // ------------------------------------------------------------------
  const drawTableHeader = (topY: number) => {
    doc.setFillColor(palette.tableHeaderFill[0], palette.tableHeaderFill[1], palette.tableHeaderFill[2]);
    doc.rect(leftMargin, topY, tableWidth, 7.5, 'F');
    if (theme === 'modern') {
      doc.setDrawColor(palette.accentRule[0], palette.accentRule[1], palette.accentRule[2]);
      doc.setLineWidth(0.5);
      doc.line(leftMargin, topY + 7.5, rightMargin, topY + 7.5);
    } else if (theme === 'monochrome' || theme === 'classic') {
      doc.setDrawColor(palette.accentRule[0], palette.accentRule[1], palette.accentRule[2]);
      doc.setLineWidth(0.45);
      doc.line(leftMargin, topY + 7.5, rightMargin, topY + 7.5);
    }

    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(palette.tableHeaderText[0], palette.tableHeaderText[1], palette.tableHeaderText[2]);

    doc.text('Sr.', leftMargin + 2, topY + 5);
    doc.text('Item Description', leftMargin + 10, topY + 5);
    doc.text('HSN', leftMargin + 68, topY + 5);
    doc.text('Qty', leftMargin + 88, topY + 5, { align: 'right' });
    doc.text('Rate', leftMargin + 107, topY + 5, { align: 'right' });
    doc.text('Disc', leftMargin + 124, topY + 5, { align: 'right' });
    doc.text('GST %', leftMargin + 140, topY + 5, { align: 'right' });
    doc.text('Taxable', leftMargin + 162, topY + 5, { align: 'right' });
    doc.text('Total', rightMargin - 2, topY + 5, { align: 'right' });
  };

  drawTableHeader(y);
  y += 7.5;

  doc.setFont(palette.fontFamily, 'normal');
  doc.setFontSize(7.6);

  invoice.items.forEach((item, index) => {
    if (y > 235) {
      doc.addPage();
      y = 15;
      drawTableHeader(y);
      y += 7.5;
    }

    const itemDescSplit = doc.splitTextToSize(item.name || '-', 54);
    const rowHeight = Math.max(itemDescSplit.length * 3.5 + 3, 7);

    if (index % 2 === 1 && theme !== 'monochrome') {
      doc.setFillColor(248, 250, 252);
      doc.rect(leftMargin, y, tableWidth, rowHeight, 'F');
    }

    doc.setDrawColor(235, 240, 245);
    doc.setLineWidth(0.2);
    doc.line(leftMargin, y + rowHeight, rightMargin, y + rowHeight);

    doc.setTextColor(18, 38, 58);
    doc.text(String(index + 1), leftMargin + 2, y + 4.5);
    doc.setFont(palette.fontFamily, 'bold');
    doc.text(itemDescSplit, leftMargin + 10, y + 4.5);
    doc.setFont(palette.fontFamily, 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text((item.itemType === 'service' ? (item.sacCode || item.hsnCode) : (item.hsnCode || item.sacCode)) || '-', leftMargin + 68, y + 4.5);
    doc.setTextColor(18, 38, 58);
    doc.text(`${item.qty} ${item.unit || 'PCS'}`, leftMargin + 88, y + 4.5, { align: 'right' });
    doc.text(`₹${item.unitPrice.toFixed(2)}`, leftMargin + 107, y + 4.5, { align: 'right' });

    const rawBase = item.unitPrice * item.qty;
    const discValue =
      item.discountType === 'percentage' ? (rawBase * item.discount) / 100 : item.discount;
    doc.text(`₹${discValue.toFixed(2)}`, leftMargin + 124, y + 4.5, { align: 'right' });
    doc.text(`${item.gstRate}%`, leftMargin + 140, y + 4.5, { align: 'right' });
    doc.text(`₹${item.taxableValue.toFixed(2)}`, leftMargin + 162, y + 4.5, { align: 'right' });
    doc.setFont(palette.fontFamily, 'bold');
    doc.text(`₹${item.total.toFixed(2)}`, rightMargin - 2, y + 4.5, { align: 'right' });
    doc.setFont(palette.fontFamily, 'normal');

    y += rowHeight;
  });

  y += 6;
  if (y > 205) {
    doc.addPage();
    y = 15;
  }

  // ------------------------------------------------------------------
  // 4. CONDITIONAL BANK DETAILS + UPI QR CODE (LEFT) & TOTALS (RIGHT)
  // ------------------------------------------------------------------
  const halfWidth = tableWidth / 2;
  const splitStartY = y;
  let leftBottomY = splitStartY;

  const hasBank = hasConfiguredBankDetails(business);
  const hasQr = Boolean(business.upiId?.trim() && qrDataUrl);

  if (hasBank || hasQr) {
    const leftBoxW = halfWidth - 4;
    const bankLines: string[] = [];
    if (business.bankName?.trim()) bankLines.push(`Bank Name: ${business.bankName.trim()}`);
    if (business.bankAccount?.trim()) bankLines.push(`A/C Number: ${business.bankAccount.trim()}`);
    if (business.bankIFSC?.trim()) bankLines.push(`IFSC: ${business.bankIFSC.trim()}`);
    if (business.bankBranch?.trim()) bankLines.push(`Branch: ${business.bankBranch.trim()}`);
    if (business.upiId?.trim()) bankLines.push(`UPI ID: ${business.upiId.trim()}`);

    const leftCardH = Math.max(hasQr ? 32 : 0, hasBank ? 10 + bankLines.length * 3.8 : 0, 28);
    doc.setFillColor(palette.cardFill[0], palette.cardFill[1], palette.cardFill[2]);
    doc.setDrawColor(palette.cardBorder[0], palette.cardBorder[1], palette.cardBorder[2]);
    doc.setLineWidth(0.35);
    if (theme === 'monochrome') {
      doc.rect(leftMargin, splitStartY, leftBoxW, leftCardH, 'FD');
    } else {
      doc.roundedRect(leftMargin, splitStartY, leftBoxW, leftCardH, 2, 2, 'FD');
    }

    let textY = splitStartY + 5;
    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(palette.primary[0], palette.primary[1], palette.primary[2]);
    doc.text(hasBank ? 'BANK TRANSFER DETAILS' : 'UPI PAYMENT QR', leftMargin + 4, textY);
    textY += 4.5;

    doc.setFont(palette.fontFamily, 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(18, 38, 58);
    const maxTextW = hasQr ? leftBoxW - 34 : leftBoxW - 8;
    bankLines.forEach((line) => {
      const wrapped = doc.splitTextToSize(line, maxTextW);
      doc.text(wrapped, leftMargin + 4, textY);
      textY += wrapped.length * 3.6;
    });

    if (hasQr && qrDataUrl) {
      const qrX = leftMargin + leftBoxW - 26;
      const qrY = splitStartY + 3.5;
      try {
        doc.addImage(qrDataUrl, 'PNG', qrX, qrY, 22, 22);
        doc.setFontSize(6.2);
        doc.setTextColor(palette.secondary[0], palette.secondary[1], palette.secondary[2]);
        doc.text('Scan to Pay (UPI)', qrX + 11, qrY + 25, { align: 'center' });
      } catch {
        // ignore QR embed failure
      }
    }

    leftBottomY = splitStartY + leftCardH;
  }

  // Right Block: Tax & Grand Total Summary
  let rightY = splitStartY + 2;
  const rightColX = leftMargin + halfWidth + 6;
  const drawTotalLine = (label: string, value: string, bold = false) => {
    doc.setFont(palette.fontFamily, bold ? 'bold' : 'normal');
    doc.setFontSize(8);
    doc.setTextColor(bold ? 18 : 62, bold ? 38 : 83, bold ? 58 : 104);
    doc.text(label, rightColX, rightY);
    doc.setTextColor(18, 38, 58);
    doc.text(value, rightMargin - 2, rightY, { align: 'right' });
    rightY += 4.6;
  };

  drawTotalLine('Subtotal (Pre-Tax):', `₹${invoice.subtotal.toFixed(2)}`);
  if (invoice.discount > 0) {
    drawTotalLine('Discount:', `- ₹${invoice.discount.toFixed(2)}`);
  }
  drawTotalLine('Taxable Amount:', `₹${invoice.taxableAmount.toFixed(2)}`);

  if (invoice.cgst > 0) {
    drawTotalLine('CGST (Centre Tax):', `₹${invoice.cgst.toFixed(2)}`);
    if ((invoice.utgst || 0) > 0) {
      drawTotalLine('UTGST (Union Territory):', `₹${Number(invoice.utgst || 0).toFixed(2)}`);
    } else {
      drawTotalLine('SGST (State Tax):', `₹${invoice.sgst.toFixed(2)}`);
    }
  } else if (invoice.igst > 0) {
    drawTotalLine('IGST (Integrated):', `₹${invoice.igst.toFixed(2)}`);
  }
  if (invoice.cess > 0) {
    drawTotalLine('Cess:', `₹${invoice.cess.toFixed(2)}`);
  }
  if (Math.abs(invoice.roundOff) > 0.01) {
    drawTotalLine('Round-off:', `₹${invoice.roundOff.toFixed(2)}`);
  }

  rightY += 1;
  doc.setFillColor(palette.totalFill[0], palette.totalFill[1], palette.totalFill[2]);
  doc.setDrawColor(palette.accentRule[0], palette.accentRule[1], palette.accentRule[2]);
  doc.setLineWidth(0.45);
  doc.rect(rightColX - 2, rightY - 3.5, rightMargin - rightColX + 2, 8, 'FD');

  rightY += 1.8;
  doc.setFont(palette.fontFamily, 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(palette.totalText[0], palette.totalText[1], palette.totalText[2]);
  doc.text('GRAND TOTAL:', rightColX, rightY);
  doc.text(`₹${invoice.grandTotal.toFixed(2)}`, rightMargin - 2, rightY, { align: 'right' });
  rightY += 7;

  y = Math.max(rightY, leftBottomY + 4);

  // ------------------------------------------------------------------
  // 5. AMOUNT IN WORDS
  // ------------------------------------------------------------------
  drawDivider(y, [226, 232, 240], 0.35);
  y += 5;
  doc.setFont(palette.fontFamily, 'bold');
  doc.setFontSize(7.8);
  doc.setTextColor(palette.primary[0], palette.primary[1], palette.primary[2]);
  doc.text('AMOUNT IN WORDS:', leftMargin, y);

  doc.setFont(palette.fontFamily, 'normal');
  doc.setTextColor(62, 83, 104);
  const wordsSplit = doc.splitTextToSize(invoice.amountInWords || '-', tableWidth - 34);
  doc.text(wordsSplit, leftMargin + 33, y);
  y += Math.max(6, wordsSplit.length * 3.8 + 2);

  drawDivider(y, [226, 232, 240], 0.35);
  y += 5;

  // ------------------------------------------------------------------
  // 5B. HSN / SAC TAX SUMMARY BLOCK
  // ------------------------------------------------------------------
  const hsnSummaryMap = new Map<string, { code: string; rate: number; taxable: number; cgst: number; sgstUt: number; igst: number }>();
  (invoice.items || []).forEach((it) => {
    const c = (it.itemType === 'service' ? (it.sacCode || it.hsnCode) : (it.hsnCode || it.sacCode)) || '-';
    const k = `${c}__${it.gstRate}`;
    const prev = hsnSummaryMap.get(k) || { code: c, rate: it.gstRate, taxable: 0, cgst: 0, sgstUt: 0, igst: 0 };
    prev.taxable += Number(it.taxableValue || 0);
    prev.cgst += Number(it.cgst || 0);
    prev.sgstUt += Number(it.sgst || 0) + Number(it.utgst || 0);
    prev.igst += Number(it.igst || 0);
    hsnSummaryMap.set(k, prev);
  });
  const hsnRows = Array.from(hsnSummaryMap.values());
  if (hsnRows.length > 0) {
    if (y > 230) {
      doc.addPage();
      y = 15;
    }
    doc.setFont(palette.fontFamily, 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(palette.primary[0], palette.primary[1], palette.primary[2]);
    doc.text('HSN / SAC TAX SUMMARY', leftMargin, y);
    y += 3.5;
    doc.setFont(palette.fontFamily, 'normal');
    doc.setFontSize(7);
    doc.setTextColor(62, 83, 104);
    hsnRows.slice(0, 8).forEach((hr) => {
      doc.text(
        `${hr.code} (${hr.rate}%)   Taxable: ₹${hr.taxable.toFixed(2)}   CGST: ₹${hr.cgst.toFixed(2)}   SGST/UT: ₹${hr.sgstUt.toFixed(2)}   IGST: ₹${hr.igst.toFixed(2)}`,
        leftMargin,
        y
      );
      y += 3.4;
    });
    y += 3;
  }

  // ------------------------------------------------------------------
  // 6. TERMS & CONDITIONS + AUTHORIZED SIGNATURE BLOCK
  // ------------------------------------------------------------------
  if (y > 245) {
    doc.addPage();
    y = 15;
  }

  const termsText = invoice.terms || business.termsTemplate || 'Thank you for your business.';
  const termsSplit = doc.splitTextToSize(termsText, halfWidth + 6);
  doc.setFont(palette.fontFamily, 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(palette.primary[0], palette.primary[1], palette.primary[2]);
  doc.text('TERMS & CONDITIONS', leftMargin, y);

  doc.setFont(palette.fontFamily, 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(palette.secondary[0], palette.secondary[1], palette.secondary[2]);
  doc.text(termsSplit, leftMargin, y + 4.5);

  doc.setFont(palette.fontFamily, 'bold');
  doc.setTextColor(palette.primary[0], palette.primary[1], palette.primary[2]);
  doc.text(`for ${business.name || 'Business'}`, rightMargin - 2, y, { align: 'right' });

  if (business.signatureUrl) {
    try {
      doc.addImage(
        business.signatureUrl,
        getFormatFromBase64(business.signatureUrl),
        rightMargin - 47,
        y + 2,
        45,
        13
      );
    } catch {
      // safe fallback
    }
  }

  doc.setDrawColor(203, 213, 225);
  doc.line(rightMargin - 58, y + 17, rightMargin - 2, y + 17);

  doc.setFont(palette.fontFamily, 'normal');
  doc.setFontSize(7);
  doc.setTextColor(palette.secondary[0], palette.secondary[1], palette.secondary[2]);
  doc.text('Authorized Representative Sign/Seal', rightMargin - 2, y + 20.5, { align: 'right' });

  doc.save(`${invoice.type.replace(/\s+/g, '')}_${invoice.invoiceNumber}.pdf`);
}

/**
 * Generate 80mm thermal receipt PDF with optional Logo and UPI QR code
 */
function generateThermalPDF(
  doc: jsPDF,
  invoice: Invoice,
  business: BusinessProfile,
  party: Party,
  qrDataUrl: string | null
): void {
  let y = 9;
  const margin = 5;
  const width = 70;

  const printLine = () => {
    doc.setDrawColor(200, 200, 200);
    doc.line(margin, y, margin + width, y);
    y += 4;
  };

  if (business.logoUrl) {
    try {
      doc.addImage(
        business.logoUrl,
        getFormatFromBase64(business.logoUrl),
        margin + width / 2 - 8,
        y,
        16,
        11
      );
      y += 13;
    } catch {
      // ignore logo error
    }
  }

  doc.setFont('NotoSans', 'bold');
  doc.setFontSize(10);
  doc.text(business.name || 'Business', margin + width / 2, y, { align: 'center' });
  y += 4;

  doc.setFont('NotoSans', 'normal');
  doc.setFontSize(7.5);
  doc.text(`GSTIN: ${business.gstin || 'Unregistered'}`, margin + width / 2, y, { align: 'center' });
  y += 3.5;
  if (business.phone) {
    doc.text(`Phone: ${business.phone}`, margin + width / 2, y, { align: 'center' });
    y += 4.5;
  }

  printLine();

  doc.setFont('NotoSans', 'bold');
  doc.setFontSize(8.5);
  doc.text(invoice.type.toUpperCase(), margin, y);
  y += 4;

  doc.setFont('NotoSans', 'normal');
  doc.setFontSize(7);
  doc.text(`Inv No: ${invoice.invoiceNumber}`, margin, y);
  doc.text(`Date: ${invoice.date}`, margin + width, y, { align: 'right' });
  y += 3.5;
  doc.text(`To: ${party.name}`, margin, y);
  if (party.gstin) {
    y += 3.5;
    doc.text(`GSTIN: ${party.gstin}`, margin, y);
  }
  y += 5;

  printLine();

  doc.setFont('NotoSans', 'bold');
  doc.text('ITEM', margin, y);
  doc.text('QTY x RATE', margin + 35, y);
  doc.text('TOTAL', margin + width, y, { align: 'right' });
  y += 4;

  doc.setFont('NotoSans', 'normal');
  invoice.items.forEach((item) => {
    const itemDescSplit = doc.splitTextToSize(item.name, 32);
    doc.text(itemDescSplit, margin, y);
    doc.text(`${item.qty} x ₹${item.unitPrice.toFixed(2)}`, margin + 35, y + 3);
    doc.text(`₹${item.total.toFixed(2)}`, margin + width, y + 3, { align: 'right' });
    y += Math.max(itemDescSplit.length * 3.5, 6) + 1;
  });

  printLine();

  const drawThermalRow = (l: string, v: string, bold = false) => {
    doc.setFont('NotoSans', bold ? 'bold' : 'normal');
    doc.text(l, margin, y);
    doc.text(v, margin + width, y, { align: 'right' });
    y += 3.5;
  };

  drawThermalRow('Subtotal:', `₹${invoice.subtotal.toFixed(2)}`);
  if (invoice.discount > 0) drawThermalRow('Discount:', `-₹${invoice.discount.toFixed(2)}`);
  if (invoice.cgst > 0) {
    drawThermalRow('CGST:', `₹${invoice.cgst.toFixed(2)}`);
    if ((invoice.utgst || 0) > 0) {
      drawThermalRow('UTGST:', `₹${Number(invoice.utgst || 0).toFixed(2)}`);
    } else {
      drawThermalRow('SGST:', `₹${invoice.sgst.toFixed(2)}`);
    }
  } else if (invoice.igst > 0) {
    drawThermalRow('IGST:', `₹${invoice.igst.toFixed(2)}`);
  }
  if (invoice.cess > 0) drawThermalRow('Cess:', `₹${invoice.cess.toFixed(2)}`);
  if (Math.abs(invoice.roundOff) > 0.01) drawThermalRow('Round-off:', `₹${invoice.roundOff.toFixed(2)}`);

  y += 1.5;
  doc.setFont('NotoSans', 'bold');
  doc.setFontSize(8.5);
  drawThermalRow('GRAND TOTAL:', `₹${invoice.grandTotal.toFixed(2)}`, true);
  y += 3;

  if (qrDataUrl && business.upiId?.trim()) {
    printLine();
    try {
      doc.addImage(qrDataUrl, 'PNG', margin + width / 2 - 12, y, 24, 24);
      y += 26;
      doc.setFontSize(6.8);
      doc.setFont('NotoSans', 'bold');
      doc.text(`Pay via UPI: ${business.upiId.trim()}`, margin + width / 2, y, { align: 'center' });
      y += 4;
    } catch {
      // ignore QR error
    }
  }

  printLine();

  doc.setFont('NotoSans', 'normal');
  doc.setFontSize(7);
  doc.text('Thank you for your business!', margin + width / 2, y, { align: 'center' });
  y += 3.5;
  doc.text('Powered by Bazaar-Guru GST', margin + width / 2, y, { align: 'center' });

  doc.save(`Receipt_${invoice.invoiceNumber}.pdf`);
}
