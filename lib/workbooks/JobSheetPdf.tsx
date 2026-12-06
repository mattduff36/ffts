import React from 'react';
import { Document, Image as PdfImage, Page, StyleSheet, Text, View } from '@react-pdf/renderer';
import { templateConfig } from '@/lib/config/template-config';
import type { Sheet } from './outputs';

const style = StyleSheet.create({
  page: {
    paddingTop: 54,
    paddingBottom: 46,
    paddingHorizontal: 36,
    fontFamily: 'Helvetica',
    fontSize: 10,
    color: '#17221d',
  },
  brand: {
    position: 'absolute',
    top: 20,
    left: 36,
    right: 36,
    fontFamily: 'Helvetica-Bold',
    fontSize: 11,
    color: '#21543e',
  },
  title: { fontSize: 21, fontFamily: 'Helvetica-Bold', marginBottom: 5 },
  job: { fontSize: 13, marginBottom: 8 },
  context: { padding: 10, backgroundColor: '#eef4ef', marginBottom: 14, lineHeight: 1.6 },
  section: {
    fontSize: 14,
    fontFamily: 'Helvetica-Bold',
    color: '#21543e',
    paddingTop: 9,
    marginBottom: 5,
  },
  field: { borderTopWidth: 0.5, borderTopColor: '#cdd8d0', paddingTop: 5, marginBottom: 7 },
  label: { fontFamily: 'Helvetica-Bold', fontSize: 9, marginBottom: 4 },
  value: { lineHeight: 1.4 },
  photo: { height: 180, width: 240, objectFit: 'contain', objectPosition: 'left' },
  caption: { fontSize: 9, color: '#3d5146', marginTop: 3 },
  footer: { position: 'absolute', bottom: 20, left: 36, right: 36, fontSize: 8, color: '#485a4f' },
});
export function JobSheetPdf({ sheet }: { sheet: Sheet }) {
  return (
    <Document title={sheet.title + ' - ' + sheet.job} author={templateConfig.branding.companyName}>
      <Page size="A4" style={style.page} wrap>
        <Text fixed style={style.brand}>
          {templateConfig.branding.companyName}
        </Text>
        <Text style={style.title}>{sheet.title}</Text>
        <Text style={style.job}>{sheet.job}</Text>
        <View style={style.context}>
          {sheet.reference && (
            <Text>
              Quote {sheet.reference} · Workbook revision {sheet.revision}
            </Text>
          )}
          <Text>{sheet.customer}</Text>
          {sheet.contact && <Text>Site contact · {sheet.contact}</Text>}
          <Text>
            {sheet.site}
            {sheet.address ? ' · ' + sheet.address : ''}
          </Text>
          {sheet.date && <Text>Visit date · {sheet.date}</Text>}
          <Text>
            {sheet.template} · version {sheet.version}
          </Text>
        </View>
        {sheet.sections.map((section, i) => (
          <View key={i}>
            <Text minPresenceAhead={38} style={style.section}>
              {section.title}
            </Text>
            {section.answers.map((answer, j) => (
              <View style={style.field} key={j}>
                <Text minPresenceAhead={15} style={style.label}>
                  {answer.label}
                </Text>
                {answer.value && <Text style={style.value}>{answer.value}</Text>}
                {answer.media?.map((image, k) => (
                  <View key={k} wrap={false}>
                    <PdfImage src={image.src} style={style.photo} />
                    {image.caption && <Text style={style.caption}>{image.caption}</Text>}
                  </View>
                ))}
              </View>
            ))}
          </View>
        ))}
        <Text
          fixed
          style={style.footer}
          render={({ pageNumber, totalPages }) =>
            sheet.title + '   ·   ' + pageNumber + ' / ' + totalPages
          }
        />
      </Page>
    </Document>
  );
}
