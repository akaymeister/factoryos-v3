'use strict';

const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const sharp = require('sharp');
const { formatMoney, formatNumber } = require('../utils/money');
const { getCompanySettings } = require('./companySettingsService');
const { financeSummary } = require('./projectFinanceService');

const LOCALES = ['tr', 'en', 'ru', 'uz'];
const PUBLIC_DIR = path.join(__dirname, '../../frontend/public');
const FONT_DIR = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
const FONT = path.join(FONT_DIR, 'DejaVuSansCondensed.ttf');
const FONT_BOLD = path.join(FONT_DIR, 'DejaVuSansCondensed-Bold.ttf');

const PAGE_MARGIN = 30;
const COLOR_TEXT = '#0f172a';
const COLOR_MUTED = '#64748b';
const COLOR_BORDER = '#cbd5e1';
const COLOR_HEAD_BG = '#f1f5f9';
const COLOR_NEG = '#dc2626';
const COLOR_POS = '#059669';

const localeCache = new Map();
function localeData(locale) {
  if (!localeCache.has(locale)) {
    const file = path.join(PUBLIC_DIR, 'locales', `${locale}.json`);
    localeCache.set(locale, JSON.parse(fs.readFileSync(file, 'utf8')));
  }
  return localeCache.get(locale);
}

function translator(locale) {
  const loc = LOCALES.includes(locale) ? locale : 'tr';
  return (key, vars = {}) => {
    const text = localeData(loc)[key] || localeData('tr')[key] || key;
    return text.replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
  };
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function stamp(date) {
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function loadLogo(logoUrl) {
  if (!logoUrl) return null;
  const file = path.resolve(PUBLIC_DIR, `.${logoUrl}`);
  if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file)) return null;
  try {
    return await sharp(fs.readFileSync(file)).png().toBuffer();
  } catch {
    return null;
  }
}

function money(value, code) {
  if (value == null) return '—';
  try { return formatMoney(value, code); } catch { return '—'; }
}

function percent(value) {
  return value == null ? '—' : `${formatNumber(value, { decimalDigits: 2 })} %`;
}

function signColor(value) {
  if (value == null || value === 0) return COLOR_TEXT;
  return value < 0 ? COLOR_NEG : COLOR_POS;
}

function buildColumns(data, t) {
  const code = data.reportingCurrency;
  const show = data.visible || {};
  const totals = data.totals || {};
  const expenseMark = (p) => (p.consumptionUncosted > 0 || p.laborHasEstimate || p.laborBlockedMonths > 0 || p.generalExpenseIncomplete ? ' *' : '');
  return [
    { head: t('projects.field.name'), weight: 2.2, cell: (p) => p.projectName, subtotal: () => t('projects.finance.subtotal') },
    { head: t('projects.field.status'), weight: 0.8, cell: (p) => t(`projects.status.${p.status}`) },
    show.contracts && { head: t('projects.finance.col.contract', { code }), num: true, cell: (p) => money(p.contractReporting, code), foot: money(totals.contractReporting, code), subtotal: (sub) => money(sub.contractReporting, code) },
    show.payments && { head: t('projects.finance.col.collected', { code }), num: true, cell: (p) => money(p.collectedReporting, code), foot: money(totals.collectedReporting, code), subtotal: (sub) => money(sub.collectedReporting, code) },
    show.remaining && { head: t('projects.finance.col.remaining', { code }), num: true, cell: (p) => money(p.remainingReporting, code), foot: money(totals.remainingReporting, code), subtotal: (sub) => money(sub.remainingReporting, code) },
    show.remaining && Number(totals.overpaymentReporting) > 0 && { head: t('projects.finance.col.overpayment', { code }), num: true, cell: (p) => money(p.overpaymentReporting, code), foot: money(totals.overpaymentReporting, code), subtotal: (sub) => money(sub.overpaymentReporting, code) },
    show.remaining && { head: t('projects.finance.col.rate'), num: true, weight: 0.75, cell: (p) => percent(p.collectedPercent), foot: percent(totals.collectedPercent), subtotal: (sub) => percent(sub.collectedPercent) },
    show.generalExpenses && { head: t('projects.expenses.total'), num: true, cell: (p) => money(p.generalExpenseReporting, code), foot: money(totals.generalExpenseReporting, code), subtotal: (sub) => money(sub.generalExpenseReporting, code) },
    show.expense && { head: t('projects.finance.col.expense', { code }), num: true, cell: (p) => money(p.expenseReporting, code) + expenseMark(p), foot: money(totals.expenseReporting, code), mark: expenseMark, subtotal: (sub) => money(sub.expenseReporting, code) },
    show.profit && { head: t('projects.finance.col.profit', { code }), num: true, cell: (p) => money(p.profitReporting, code), foot: money(totals.profitReporting, code), color: (p) => signColor(p.profitReporting), footColor: signColor(totals.profitReporting), subtotal: (sub) => money(sub.profitReporting, code), subtotalColor: (sub) => signColor(sub.profitReporting) },
    show.profit && { head: t('projects.finance.col.margin'), num: true, weight: 0.75, cell: (p) => percent(p.marginPercent), foot: percent(totals.marginPercent), color: (p) => signColor(p.marginPercent), footColor: signColor(totals.marginPercent), subtotal: (sub) => percent(sub.marginPercent), subtotalColor: (sub) => signColor(sub.marginPercent) }
  ].filter(Boolean).map((c) => ({ weight: 1, ...c }));
}

function drawHeader(doc, { logo, companyName, title, createdLabel }) {
  const top = PAGE_MARGIN;
  const width = doc.page.width - PAGE_MARGIN * 2;
  const sideWidth = 170;
  if (logo) {
    doc.image(logo, PAGE_MARGIN, top, { fit: [120, 46], align: 'left', valign: 'center' });
  }
  doc.font(FONT_BOLD).fontSize(14).fillColor(COLOR_TEXT)
    .text(companyName || '', PAGE_MARGIN + sideWidth, top + 4, { width: width - sideWidth * 2, align: 'center' });
  doc.font(FONT).fontSize(11).fillColor(COLOR_TEXT)
    .text(title, PAGE_MARGIN + sideWidth, doc.y + 2, { width: width - sideWidth * 2, align: 'center' });
  doc.font(FONT).fontSize(8.5).fillColor(COLOR_MUTED)
    .text(createdLabel, PAGE_MARGIN + width - sideWidth, top + 4, { width: sideWidth, align: 'right' });
  const lineY = top + 54;
  doc.moveTo(PAGE_MARGIN, lineY).lineTo(PAGE_MARGIN + width, lineY).lineWidth(0.8).strokeColor(COLOR_BORDER).stroke();
  doc.y = lineY + 10;
}

function drawKpis(doc, kpis) {
  if (!kpis.length) return;
  const width = doc.page.width - PAGE_MARGIN * 2;
  const gap = 6;
  const boxW = (width - gap * (kpis.length - 1)) / kpis.length;
  const boxH = 34;
  const y = doc.y;
  kpis.forEach((k, i) => {
    const x = PAGE_MARGIN + i * (boxW + gap);
    doc.roundedRect(x, y, boxW, boxH, 3).lineWidth(0.6).strokeColor(COLOR_BORDER).stroke();
    const fit = (text, font, size, min) => {
      let s = size;
      doc.font(font);
      while (s > min && doc.fontSize(s).widthOfString(text) > boxW - 10) s -= 0.25;
      return s;
    };
    doc.font(FONT).fontSize(fit(k.label, FONT, 6.5, 5)).fillColor(COLOR_MUTED)
      .text(k.label, x + 5, y + 5, { width: boxW - 10, lineBreak: false, ellipsis: true, height: 10 });
    doc.font(FONT_BOLD).fontSize(fit(k.value, FONT_BOLD, 9, 6.5)).fillColor(k.color || COLOR_TEXT)
      .text(k.value, x + 5, y + 18, { width: boxW - 10, lineBreak: false, ellipsis: true, height: 12 });
  });
  doc.y = y + boxH + 10;
}

function customerTitle(project, t) {
  if (project.customerPartyId && (project.customerCurrentName || project.customerName)) {
    return project.customerCurrentName || project.customerName;
  }
  const name = String(project.customerName || '').trim();
  return name || t('projects.receivable.unlinked');
}

function customerGroups(projects, t) {
  const map = new Map();
  for (const project of projects || []) {
    const key = project.customerPartyId
      ? `id:${project.customerPartyId}`
      : `name:${String(project.customerName || '').trim().toLocaleLowerCase('tr')}`;
    if (!map.has(key)) map.set(key, { title: customerTitle(project, t), projects: [] });
    map.get(key).projects.push(project);
  }
  const unlinked = t('projects.receivable.unlinked');
  const groups = [...map.values()];
  groups.sort((a, b) => {
    if (a.title === unlinked) return 1;
    if (b.title === unlinked) return -1;
    return a.title.localeCompare(b.title, 'tr', { sensitivity: 'base' });
  });
  for (const group of groups) {
    group.projects.sort((a, b) => String(a.projectName || '').localeCompare(String(b.projectName || ''), 'tr', { sensitivity: 'base' }));
  }
  return groups;
}

function groupTotals(projects, show) {
  const sum = (key) => projects.reduce((total, project) => total + (Number(project[key]) || 0), 0);
  const contract = sum('contractReporting');
  const collected = sum('collectedReporting');
  const blocked = projects.some((project) => project.costIncomplete || project.generalExpenseIncomplete);
  const expense = blocked ? null : sum('expenseReporting');
  const profit = expense == null ? null : contract - expense;
  const percentOf = (part, whole) => (whole > 0 ? (part / whole) * 100 : null);
  return {
    contractReporting: show.contracts ? contract : null,
    collectedReporting: show.payments ? collected : null,
    remainingReporting: show.remaining ? sum('remainingReporting') : null,
    overpaymentReporting: show.remaining ? sum('overpaymentReporting') : null,
    collectedPercent: show.remaining ? percentOf(collected, contract) : null,
    generalExpenseReporting: show.generalExpenses ? sum('generalExpenseReporting') : null,
    expenseReporting: show.expense ? expense : null,
    profitReporting: show.profit ? profit : null,
    marginPercent: show.profit && profit != null ? percentOf(profit, contract) : null
  };
}

function drawTable(doc, columns, groups, footLabel, emptyLabel, show) {
  const rows = groups.flatMap((group) => group.projects);
  const width = doc.page.width - PAGE_MARGIN * 2;
  const padX = 3;
  const longestHeadWord = (c) => {
    doc.font(FONT_BOLD).fontSize(7);
    return Math.max(...String(c.head).split(/\s+/).map((w) => doc.widthOfString(w)));
  };
  const numWidth = (c) => {
    const headWidth = longestHeadWord(c);
    doc.font(FONT_BOLD).fontSize(7.5);
    const values = [...rows.map((r) => c.cell(r)), c.foot || ''];
    return Math.max(headWidth, ...values.map((v) => doc.widthOfString(String(v)))) + padX * 2 + 2;
  };
  const fixed = columns.map((c) => (c.num ? numWidth(c) : 0));
  const fixedTotal = fixed.reduce((s, w) => s + w, 0);
  const textWeight = columns.reduce((s, c) => s + (c.num ? 0 : c.weight), 0);
  const free = width - fixedTotal;
  const widths = free > 150
    ? columns.map((c, i) => (c.num ? fixed[i] : (free * c.weight) / textWeight))
    : columns.map((c) => (width * c.weight) / columns.reduce((s, x) => s + x.weight, 0));
  if (columns[0] && !columns[0].num && rows.length) {
    doc.font(FONT).fontSize(7.5);
    const need = Math.max(...rows.map((r) => doc.widthOfString(String(columns[0].cell(r))))) + padX * 2 + 1;
    const donor = widths.findIndex((w, i) => i > 0 && !columns[i].num);
    const extra = need - widths[0];
    if (extra > 0 && donor > 0 && widths[donor] - extra > 60) {
      widths[0] += extra;
      widths[donor] -= extra;
    }
  }
  const padY = 3.5;
  const bottomLimit = () => doc.page.height - PAGE_MARGIN - 18;

  const rowHeight = (cells, font, size) => {
    doc.font(font).fontSize(size);
    return Math.max(...cells.map((text, i) => doc.heightOfString(String(text), { width: widths[i] - padX * 2 }))) + padY * 2;
  };

  const drawRow = (cells, { font = FONT, size = 7.5, fill = null, colors = [], border = true } = {}) => {
    const h = rowHeight(cells, font, size);
    const y = doc.y;
    if (fill) doc.rect(PAGE_MARGIN, y, width, h).fill(fill);
    let x = PAGE_MARGIN;
    cells.forEach((text, i) => {
      doc.font(font).fontSize(size).fillColor(colors[i] || COLOR_TEXT)
        .text(String(text), x + padX, y + padY, { width: widths[i] - padX * 2, align: columns[i].num ? 'right' : 'left' });
      x += widths[i];
    });
    if (border) {
      doc.moveTo(PAGE_MARGIN, y + h).lineTo(PAGE_MARGIN + width, y + h).lineWidth(0.4).strokeColor(COLOR_BORDER).stroke();
    }
    doc.y = y + h;
    return h;
  };

  const header = columns.map((c) => c.head);
  const drawHeaderRow = () => drawRow(header, { font: FONT_BOLD, size: 7, fill: COLOR_HEAD_BG });
  drawHeaderRow();

  if (!rows.length) {
    doc.font(FONT).fontSize(8).fillColor(COLOR_MUTED).text(emptyLabel, PAGE_MARGIN + padX, doc.y + 6);
    return;
  }

  const drawGroupTitle = (title) => {
    doc.font(FONT_BOLD).fontSize(8);
    const h = doc.heightOfString(title, { width: width - padX * 2 }) + padY * 2;
    if (doc.y + h > bottomLimit()) {
      doc.addPage();
      doc.y = PAGE_MARGIN;
      drawHeaderRow();
    }
    const y = doc.y;
    doc.rect(PAGE_MARGIN, y, width, h).fill('#e8eef5');
    doc.font(FONT_BOLD).fontSize(8).fillColor(COLOR_TEXT)
      .text(title, PAGE_MARGIN + padX, y + padY, { width: width - padX * 2 });
    doc.y = y + h;
  };

  for (const group of groups) {
    drawGroupTitle(group.title);
    for (const row of group.projects) {
      const cells = columns.map((c) => c.cell(row));
      if (doc.y + rowHeight(cells, FONT, 7.5) > bottomLimit()) {
        doc.addPage();
        doc.y = PAGE_MARGIN;
        drawHeaderRow();
        drawGroupTitle(group.title);
      }
      drawRow(cells, { colors: columns.map((c) => (c.color ? c.color(row) : c.muted ? COLOR_MUTED : null)) });
    }
    if (group.projects.length > 1) {
      const sub = groupTotals(group.projects, show);
      const cells = columns.map((c) => (c.subtotal ? c.subtotal(sub) : ''));
      if (doc.y + rowHeight(cells, FONT_BOLD, 7.5) > bottomLimit()) {
        doc.addPage();
        doc.y = PAGE_MARGIN;
        drawHeaderRow();
      }
      drawRow(cells, {
        font: FONT_BOLD,
        colors: columns.map((c) => (c.subtotalColor ? c.subtotalColor(sub) : null))
      });
    }
  }

  const firstNum = columns.findIndex((c) => c.num);
  if (firstNum > 0) {
    const foot = columns.map((c, i) => (i === 0 ? footLabel : i < firstNum ? '' : c.foot));
    if (doc.y + rowHeight(foot, FONT_BOLD, 7.5) > bottomLimit()) {
      doc.addPage();
      doc.y = PAGE_MARGIN;
      drawHeaderRow();
    }
    const y = doc.y;
    doc.moveTo(PAGE_MARGIN, y).lineTo(PAGE_MARGIN + width, y).lineWidth(1).strokeColor(COLOR_TEXT).stroke();
    drawRow(foot, {
      font: FONT_BOLD,
      colors: columns.map((c) => c.footColor || (c.muted ? COLOR_MUTED : null))
    });
  }
}

function drawNotes(doc, notes) {
  const width = doc.page.width - PAGE_MARGIN * 2;
  doc.y += 8;
  for (const note of notes) {
    doc.font(FONT).fontSize(7).fillColor(COLOR_MUTED);
    if (doc.y + doc.heightOfString(note, { width }) > doc.page.height - PAGE_MARGIN - 18) {
      doc.addPage();
      doc.y = PAGE_MARGIN;
    }
    doc.text(note, PAGE_MARGIN, doc.y, { width });
    doc.y += 2;
  }
}

function drawPageNumbers(doc, t) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(FONT).fontSize(7).fillColor(COLOR_MUTED)
      .text(t('projects.finance.pdf.page', { page: i + 1, total: range.count }),
        PAGE_MARGIN, doc.page.height - PAGE_MARGIN + 6, { width: doc.page.width - PAGE_MARGIN * 2, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

/**
 * Finans Özeti kartının PDF'i. İçerik ve yetki kuralları financeSummary ile aynıdır.
 */
async function financeSummaryPdf({ status, search, flags, locale }) {
  const t = translator(locale);
  const [data, company] = await Promise.all([
    financeSummary({ status, search, flags }),
    getCompanySettings().catch(() => ({}))
  ]);
  const logo = await loadLogo(company.logoUrl);
  const code = data.reportingCurrency;
  const show = data.visible || {};
  const totals = data.totals || {};
  const createdAt = new Date();

  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: PAGE_MARGIN,
    bufferPages: true,
    info: { Title: t('page.projects.finance'), Author: company.companyName || 'FactoryOS', Creator: 'FactoryOS V3' }
  });
  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  drawHeader(doc, {
    logo,
    companyName: company.companyName,
    title: t('page.projects.finance'),
    createdLabel: `${t('projects.finance.pdf.created')}: ${stamp(createdAt)}`
  });

  const filterText = [
    `${t('projects.filter.status')}: ${t(`projects.filter.${['active', 'inactive', 'archived', 'all'].includes(status) ? status : 'active'}`)}`,
    search ? `${t('admin.users.search')}: ${search}` : null,
    t('projects.finance.currency_note', { code })
  ].filter(Boolean).join('   ·   ');
  doc.font(FONT).fontSize(8).fillColor(COLOR_MUTED).text(filterText, PAGE_MARGIN, doc.y);
  doc.y += 6;

  drawKpis(doc, [
    { label: t('projects.finance.kpi.count'), value: String(totals.projectCount) },
    show.contracts && { label: t('projects.finance.kpi.contract', { code }), value: money(totals.contractReporting, code) },
    show.payments && { label: t('projects.finance.kpi.collected', { code }), value: money(totals.collectedReporting, code) },
    show.remaining && { label: t('projects.finance.kpi.remaining', { code }), value: money(totals.remainingReporting, code) },
    show.remaining && { label: t('projects.finance.kpi.rate'), value: percent(totals.collectedPercent) },
    show.expense && { label: t('projects.finance.kpi.expense', { code }), value: money(totals.expenseReporting, code) },
    show.profit && { label: t('projects.finance.kpi.profit', { code }), value: money(totals.profitReporting, code), color: signColor(totals.profitReporting) },
    show.profit && { label: t('projects.finance.kpi.margin'), value: percent(totals.marginPercent), color: signColor(totals.marginPercent) }
  ].filter(Boolean));

  const columns = buildColumns(data, t);
  drawTable(doc, columns, customerGroups(data.projects || [], t), t('projects.finance.total'), t('projects.finance.empty'), show);

  const notes = [t('projects.finance.note')];
  if (show.expense) notes.push(t('projects.finance.expense_note'));
  if (show.expense && (data.projects || []).some((p) => p.consumptionUncosted > 0 || p.laborHasEstimate || p.laborBlockedMonths > 0)) {
    notes.push(t('projects.finance.pdf.mark'));
  }
  drawNotes(doc, notes);
  drawPageNumbers(doc, t);
  doc.end();

  const datePart = `${createdAt.getFullYear()}-${pad(createdAt.getMonth() + 1)}-${pad(createdAt.getDate())}`;
  return { buffer: await done, filename: `proje-finans-ozeti-${datePart}.pdf` };
}

module.exports = { financeSummaryPdf };
