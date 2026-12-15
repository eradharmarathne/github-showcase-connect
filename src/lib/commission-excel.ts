// Builds the management-commission workbook in the same layout as the
// "BREEZE AND TIDE COMMISSION" sheets: one sheet with every booking and a
// subtotal per month, then one sheet per month.

export interface CommissionExcelRow {
	reservation_number: string | null;
	guest_name: string;
	guest_nationality: string | null;
	adults: number | null;
	check_in_date: string;
	check_out_date: string;
	nights: number;
	booking_source: string | null;
	agent_name: string | null;
	gross_amount: number;
	platform_fee: number;
	bank_charges: number;
	commission_base: number;
	commission_rate: number;
	commission: number;
	paid_commission: number | null;
	paid_on: string | null;
}

const HEADERS = [
	"S/NO",
	"Platform",
	"Check-In",
	"Check-Out",
	"Nights",
	"Guest",
	"Nationality",
	"PAX",
	"Gross",
	"Platform Fee",
	"Bank Charges",
	"Net",
	"Rate",
	"Commission",
	"Paid",
	"Paid on",
];

const MONEY = "#,##0.00";

const platformName = (row: CommissionExcelRow) =>
	(
		row.agent_name?.replace(/^.*? - /, "") ||
		row.booking_source ||
		""
	).toUpperCase();

const monthKey = (date: string) => date.slice(0, 7);

const monthTitle = (key: string) =>
	new Date(`${key}-01T00:00:00`)
		.toLocaleDateString("en-GB", { month: "long", year: "numeric" })
		.toUpperCase();

const toDate = (iso: string) => {
	const [y, m, d] = iso.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d));
};

export async function downloadCommissionWorkbook(
	rows: CommissionExcelRow[],
	options: { title: string; currency: string; fileName: string },
) {
	const ExcelJS = (await import("exceljs")).default;
	const workbook = new ExcelJS.Workbook();
	workbook.created = new Date();

	type Sheet = ReturnType<typeof workbook.addWorksheet>;

	const setup = (sheet: Sheet, title: string) => {
		sheet.columns = [
			{ width: 6 },
			{ width: 14 },
			{ width: 12 },
			{ width: 12 },
			{ width: 7 },
			{ width: 28 },
			{ width: 14 },
			{ width: 6 },
			{ width: 14 },
			{ width: 13 },
			{ width: 13 },
			{ width: 14 },
			{ width: 7 },
			{ width: 14 },
			{ width: 14 },
			{ width: 12 },
		];
		const titleRow = sheet.addRow([title]);
		titleRow.font = { bold: true, size: 14 };
		sheet.addRow([
			`Amounts in ${options.currency}. Net = Gross - Platform Fee - Bank Charges. Commission = Net x Rate.`,
		]).font = {
			italic: true,
			size: 9,
		};
		const header = sheet.addRow(HEADERS);
		header.font = { bold: true, color: { argb: "FFFFFFFF" } };
		header.eachCell((cell) => {
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: "FF1F3A5F" },
			};
		});
		sheet.views = [{ state: "frozen", ySplit: 3 }];
	};

	const addBooking = (sheet: Sheet, row: CommissionExcelRow, no: number) => {
		const r = sheet.addRow([
			no,
			platformName(row),
			toDate(row.check_in_date),
			toDate(row.check_out_date),
			row.nights,
			row.guest_name,
			row.guest_nationality || "",
			row.adults ?? "",
			Number(row.gross_amount),
			Number(row.platform_fee),
			Number(row.bank_charges),
			Number(row.commission_base),
			Number(row.commission_rate) / 100,
			Number(row.commission),
			row.paid_commission === null ? "" : Number(row.paid_commission),
			row.paid_on
				? toDate(row.paid_on)
				: row.paid_commission === null
					? "NOT PAID"
					: "",
		]);
		r.getCell(3).numFmt = "dd-mmm-yy";
		r.getCell(4).numFmt = "dd-mmm-yy";
		r.getCell(16).numFmt = "dd-mmm-yy";
		for (const c of [9, 10, 11, 12, 14, 15]) r.getCell(c).numFmt = MONEY;
		r.getCell(13).numFmt = "0%";
		if (row.paid_commission === null) {
			r.getCell(16).font = { bold: true, color: { argb: "FFC0392B" } };
		}
	};

	const addSubtotal = (
		sheet: Sheet,
		label: string,
		group: CommissionExcelRow[],
	) => {
		const sum = (f: (r: CommissionExcelRow) => number) =>
			group.reduce((acc, r) => acc + f(r), 0);
		const r = sheet.addRow([
			"",
			label,
			"",
			"",
			"",
			"",
			"",
			"",
			sum((r) => Number(r.gross_amount)),
			sum((r) => Number(r.platform_fee)),
			sum((r) => Number(r.bank_charges)),
			sum((r) => Number(r.commission_base)),
			"",
			sum((r) => Number(r.commission)),
			sum((r) => Number(r.paid_commission || 0)),
			"",
		]);
		r.font = { bold: true };
		for (const c of [9, 10, 11, 12, 14, 15]) r.getCell(c).numFmt = MONEY;
		r.eachCell((cell) => {
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: "FFE3E8EF" },
			};
		});
	};

	const months = new Map<string, CommissionExcelRow[]>();
	for (const row of rows) {
		const key = monthKey(row.check_in_date);
		months.set(key, [...(months.get(key) || []), row]);
	}

	const all = workbook.addWorksheet("All bookings");
	setup(all, options.title);
	let no = 1;
	for (const [key, group] of months) {
		for (const row of group) addBooking(all, row, no++);
		addSubtotal(all, monthTitle(key), group);
	}
	all.addRow([]);
	addSubtotal(all, "TOTAL", rows);

	const rates = new Map<string, number>();
	for (const row of rows)
		rates.set(platformName(row), Number(row.commission_rate));
	all.addRow([]);
	for (const [platform, rate] of rates) {
		all.addRow(["", `${platform} (${rate}% commission)`]);
	}

	for (const [key, group] of months) {
		const sheet = workbook.addWorksheet(monthTitle(key).slice(0, 31));
		setup(sheet, `${options.title} - ${monthTitle(key)}`);
		group.forEach((row, i) => addBooking(sheet, row, i + 1));
		addSubtotal(sheet, "TOTAL", group);
	}

	const buffer = await workbook.xlsx.writeBuffer();
	const blob = new Blob([buffer], {
		type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	});
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = options.fileName;
	a.click();
	URL.revokeObjectURL(url);
}
