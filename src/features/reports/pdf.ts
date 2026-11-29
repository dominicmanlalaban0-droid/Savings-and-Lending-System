/**
 * PDF exporter. `jspdf` + `jspdf-autotable` are imported dynamically so they are split out of the
 * main bundle and only downloaded when a user exports.
 */
import { buildPdfModel, pageLabel, type PdfModel } from './export-model'
import type { ReportDocument } from './framework'

const MARGIN = 40

export async function renderPdf(model: PdfModel): Promise<Blob> {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()

  doc.setFontSize(16)
  doc.text(model.title, MARGIN, MARGIN + 6)
  doc.setFontSize(9)
  let y = MARGIN + 24
  for (const line of model.headerLines) {
    doc.text(line, MARGIN, y)
    y += 12
  }

  const columnStyles = Object.fromEntries(
    model.rightAligned.map((i) => [i, { halign: 'right' as const }]),
  )
  model.groups.forEach((group, index) => {
    const last = index === model.groups.length - 1
    if (index > 0) {
      doc.addPage()
      y = MARGIN + 16
    }
    if (group.title !== null) {
      doc.setFontSize(11)
      doc.text(group.title, MARGIN, y + 4)
      doc.setFontSize(9)
      y += 14
    }
    autoTable(doc, {
      head: [model.head],
      body: group.body,
      foot: last && model.foot ? [model.foot] : undefined,
      startY: y + 4,
      margin: { top: MARGIN + 16, left: MARGIN, right: MARGIN, bottom: MARGIN },
      showHead: 'everyPage',
      showFoot: 'lastPage',
      styles: { fontSize: 8, cellPadding: 3 },
      headStyles: { fillColor: [38, 38, 38] },
      footStyles: { fillColor: [235, 235, 235], textColor: [20, 20, 20], fontStyle: 'bold' },
      columnStyles,
    })
  })

  const pages = doc.getNumberOfPages()
  for (let page = 1; page <= pages; page++) {
    doc.setPage(page)
    doc.setFontSize(8)
    doc.text(model.runningHeader, MARGIN, MARGIN - 16)
    doc.text(pageLabel(page, pages), pageWidth - MARGIN, pageHeight - MARGIN / 2, {
      align: 'right',
    })
  }
  return doc.output('blob')
}

export function exportPdf(report: ReportDocument): Promise<Blob> {
  return renderPdf(buildPdfModel(report))
}
