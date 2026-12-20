// Builds a tiny, valid, uncompressed PDF (with optional metadata) for tests.
export function makeTestPdf(options: {
	title?: string;
	author?: string;
	pages?: string[];
} = {}): Buffer {
	const pages = options.pages ?? ["Hello PDF world"];
	const objects: string[] = [];
	const add = (body: string): number => {
		objects.push(body);
		return objects.length;
	};
	const escape = (value: string) => value.replace(/[()\\]/g, "\\$&");

	const catalogId = add("");
	const pagesId = add("");
	const fontId = add(
		"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
	);
	const pageIds: number[] = [];
	for (const text of pages) {
		const stream = `BT /F1 18 Tf 72 720 Td (${escape(text)}) Tj ET`;
		const contentId = add(
			`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
		);
		const pageId = add(
			`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
		);
		pageIds.push(pageId);
	}
	let infoId: number | null = null;
	if (options.title || options.author) {
		const parts: string[] = [];
		if (options.title) parts.push(`/Title (${escape(options.title)})`);
		if (options.author) parts.push(`/Author (${escape(options.author)})`);
		infoId = add(`<< ${parts.join(" ")} >>`);
	}
	objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
	objects[pagesId - 1] =
		`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;

	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [];
	for (let index = 0; index < objects.length; index++) {
		offsets.push(Buffer.byteLength(pdf, "utf8"));
		pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
	}
	const xrefOffset = Buffer.byteLength(pdf, "utf8");
	pdf += `xref\n0 ${objects.length + 1}\n`;
	pdf += "0000000000 65535 f \n";
	for (const offset of offsets) {
		pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R${infoId ? ` /Info ${infoId} 0 R` : ""} >>\n`;
	pdf += `startxref\n${xrefOffset}\n%%EOF\n`;
	return Buffer.from(pdf, "utf8");
}
