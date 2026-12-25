import PDFDocument from 'pdfkit';
import type { Soc2ReportData } from '@vaults3/shared';

/**
 * Generates an auditor-ready SOC 2 / ISO 27001 Backup Verification PDF Buffer
 * using pdfkit directly in Node.js (zero headless browser overhead).
 */
export async function generateSoc2VerificationPdf(data: Soc2ReportData): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 48,
      info: {
        Title: `VaultS3 SOC 2 Backup Verification - ${data.cloudId}`,
        Author: 'VaultS3 Backup & Restore for Jira Cloud',
        Subject: 'SOC 2 / ISO 27001 Backup Verification Certificate',
        CreationDate: new Date(data.generatedAt)
      }
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer | Uint8Array) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const primaryBlue = '#0052CC';
    const textDark = '#172B4D';
    const textMuted = '#5E6C84';
    const borderGray = '#DFE1E6';
    const surfaceBg = '#F4F5F7';
    const successGreen = '#006644';
    const dangerRed = '#BF2600';

    const pageWidth = doc.page.width - 96;

    // Header Bar
    doc.rect(48, 48, pageWidth, 6).fill(primaryBlue);

    doc
      .font('Helvetica-Bold')
      .fontSize(20)
      .fillColor(textDark)
      .text('VaultS3 Backup Verification Certificate', 48, 68);

    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor(textMuted)
      .text('SOC 2 Type II & ISO 27001 Independent Backup Evidence Report', 48, 94);

    doc
      .font('Helvetica-Bold')
      .fontSize(9)
      .fillColor(primaryBlue)
      .text(`CERT ID: ${data.certificateId}`, 48, 72, { align: 'right', width: pageWidth });

    doc
      .font('Helvetica')
      .fontSize(8.5)
      .fillColor(textMuted)
      .text(`Generated: ${data.generatedAt}`, 48, 86, { align: 'right', width: pageWidth });

    doc.moveTo(48, 118).lineTo(48 + pageWidth, 118).strokeColor(borderGray).lineWidth(1).stroke();

    // Section 1: Tenant & Environment
    let y = 134;
    doc.font('Helvetica-Bold').fontSize(11).fillColor(textDark).text('1. Protected Environment', 48, y);
    y += 18;

    doc.roundedRect(48, y, pageWidth, 76, 4).fillAndStroke(surfaceBg, borderGray);

    const drawMetaRow = (label: string, value: string, xPos: number, yPos: number, width: number) => {
      doc.font('Helvetica-Bold').fontSize(8).fillColor(textMuted).text(label.toUpperCase(), xPos, yPos, { width });
      doc.font('Helvetica').fontSize(9.5).fillColor(textDark).text(value, xPos, yPos + 11, { width });
    };

    const colWidth = pageWidth / 2 - 20;
    drawMetaRow('Jira Cloud Site URL', data.siteUrl, 62, y + 12, colWidth);
    drawMetaRow('Atlassian Cloud ID', data.cloudId, 62 + colWidth + 16, y + 12, colWidth);
    drawMetaRow(
      'Backup Schedule',
      `${data.scheduleEnabled ? 'ENABLED' : 'PAUSED'} — ${data.cronExpression} (${data.timezone})`,
      62,
      y + 42,
      colWidth
    );
    drawMetaRow(
      'Last Restore Test',
      data.lastRestoreTestAt ? data.lastRestoreTestAt : 'No restore test recorded yet',
      62 + colWidth + 16,
      y + 42,
      colWidth
    );

    y += 94;

    // Section 2: 90-Day Health KPIs
    doc.font('Helvetica-Bold').fontSize(11).fillColor(textDark).text('2. 90-Day Backup Reliability Summary', 48, y);
    y += 18;

    const cardGap = 10;
    const cardWidth = (pageWidth - cardGap * 3) / 4;
    const kpis = [
      {
        label: '90-Day Health',
        value: `${data.ninetyDaySuccessRatePct.toFixed(1)}%`,
        color: data.ninetyDaySuccessRatePct >= 95 ? successGreen : dangerRed
      },
      {
        label: 'Runs (90d)',
        value: `${data.ninetyDaySuccessfulRuns} / ${data.ninetyDayTotalRuns}`,
        color: textDark
      },
      {
        label: 'Protected Issues',
        value: String(data.totalProtectedIssues),
        color: textDark
      },
      {
        label: 'Dedup Saved',
        value: `${data.dedupSavingsPct.toFixed(1)}%`,
        color: primaryBlue
      }
    ];

    kpis.forEach((kpi, idx) => {
      const cardX = 48 + idx * (cardWidth + cardGap);
      doc.roundedRect(cardX, y, cardWidth, 54, 4).fillAndStroke('#FFFFFF', borderGray);
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(textMuted).text(kpi.label.toUpperCase(), cardX + 10, y + 10, {
        width: cardWidth - 20
      });
      doc.font('Helvetica-Bold').fontSize(16).fillColor(kpi.color).text(kpi.value, cardX + 10, y + 25, {
        width: cardWidth - 20
      });
    });

    y += 74;

    // Section 3: Zero-Trust BYO Storage & IAM Controls
    doc
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor(textDark)
      .text('3. Bring-Your-Own-Storage (BYOS) Security Controls', 48, y);
    y += 18;

    const controls = [
      {
        control: 'Storage Destination',
        detail: `${data.storageProvider.toUpperCase()} — ${data.bucketName}${data.region ? ` (${data.region})` : ''}`,
        status: data.lastStorageVerifiedAt ? 'VERIFIED' : 'CONFIGURED',
        ok: true
      },
      {
        control: 'Server-Side Encryption (SSE)',
        detail: 'Customer bucket encryption-at-rest verified via cloud API probe',
        status: data.encryptionVerified ? 'PASS' : 'UNVERIFIED',
        ok: data.encryptionVerified
      },
      {
        control: 'Bucket Versioning / Immutability',
        detail: 'Object versioning enabled to protect against accidental overwrite',
        status: data.versioningVerified ? 'PASS' : 'UNVERIFIED',
        ok: data.versioningVerified
      },
      {
        control: 'IAM Least-Privilege (No DeleteObject)',
        detail: 's3:DeleteObject intentionally omitted from VaultS3 role policy',
        status: data.leastPrivilegeNoDeleteConfirmed ? 'PASS' : 'PENDING',
        ok: data.leastPrivilegeNoDeleteConfirmed
      },
      {
        control: 'Anomaly Guard Threshold',
        detail: `High-priority alert fires if issue/attachment counts drop > ${data.anomalyDropThresholdPct}%`,
        status: 'ACTIVE',
        ok: true
      },
      {
        control: 'Zero Customer Data Custody',
        detail: 'Jira issues, comments & attachments stream directly to customer storage; 0 payloads in VaultS3 DB',
        status: 'ENFORCED',
        ok: true
      }
    ];

    controls.forEach((row) => {
      doc.roundedRect(48, y, pageWidth, 29, 3).fillAndStroke('#FFFFFF', borderGray);
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor(textDark).text(row.control, 58, y + 5, { width: 220 });
      doc.font('Helvetica').fontSize(7.5).fillColor(textMuted).text(row.detail, 58, y + 16, { width: pageWidth - 115 });
      doc
        .font('Helvetica-Bold')
        .fontSize(8)
        .fillColor(row.ok ? successGreen : dangerRed)
        .text(row.status, 48 + pageWidth - 92, y + 10, { width: 80, align: 'right' });
      y += 33;
    });

    y += 14;

    // Section 4: Recent SHA-256 Manifest Checksums
    doc
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor(textDark)
      .text('4. Recent Snapshot Integrity Checksums (SHA-256)', 48, y);
    y += 18;

    doc.rect(48, y, pageWidth, 20).fill(surfaceBg);
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(textMuted);
    doc.text('COMPLETED AT', 56, y + 6, { width: 120 });
    doc.text('RUN ID', 180, y + 6, { width: 70 });
    doc.text('ISSUES', 252, y + 6, { width: 46, align: 'right' });
    doc.text('MANIFEST SHA-256', 308, y + 6, { width: pageWidth - 268 });
    y += 20;

    const manifests = data.recentManifests.slice(0, 10);
    if (manifests.length === 0) {
      doc.rect(48, y, pageWidth, 24).strokeColor(borderGray).stroke();
      doc
        .font('Helvetica-Oblique')
        .fontSize(8.5)
        .fillColor(textMuted)
        .text('No completed backup manifests recorded in this reporting window.', 56, y + 8);
      y += 24;
    } else {
      for (const m of manifests) {
        if (y > doc.page.height - 96) {
          doc.addPage();
          y = 48;
        }
        doc.rect(48, y, pageWidth, 20).strokeColor(borderGray).lineWidth(0.5).stroke();
        doc.font('Helvetica').fontSize(7.5).fillColor(textDark).text(m.completedAt, 56, y + 6, { width: 120 });
        doc.font('Courier').fontSize(7).fillColor(textMuted).text(m.runId.slice(0, 8), 180, y + 6.5, { width: 70 });
        doc
          .font('Helvetica')
          .fontSize(7.5)
          .fillColor(textDark)
          .text(String(m.issuesCount), 252, y + 6, { width: 46, align: 'right' });
        doc
          .font('Courier')
          .fontSize(6.5)
          .fillColor(textMuted)
          .text(m.manifestSha256, 308, y + 6.5, { width: pageWidth - 268, lineBreak: false });
        y += 20;
      }
    }

    // Footer Attestation
    const footerY = Math.min(doc.page.height - 72, Math.max(y + 24, doc.page.height - 86));
    doc.moveTo(48, footerY).lineTo(48 + pageWidth, footerY).strokeColor(borderGray).lineWidth(0.75).stroke();
    doc
      .font('Helvetica')
      .fontSize(7.5)
      .fillColor(textMuted)
      .text(
        'Attestation: This certificate reflects metadata verified directly against the customer-owned storage bucket and VaultS3 control plane. VaultS3 maintains zero custody of Jira issue payloads, comments, attachments, or user PII. Manifest hashes may be independently validated against manifest.json inside the customer bucket.',
        48,
        footerY + 8,
        { width: pageWidth, align: 'left' }
      );

    doc.end();
  });
}
