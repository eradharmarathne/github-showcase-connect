import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	CheckCircle2,
	FileSpreadsheet,
	Pencil,
	Percent,
	Trash2,
	Wallet,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableFooter,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/context/auth-context";
import { useLocationContext } from "@/context/location-context";
import { supabase } from "@/integrations/supabase/client";
import { downloadCommissionWorkbook } from "@/lib/commission-excel";

interface CommissionRow {
	reservation_id: string;
	reservation_number: string | null;
	guest_name: string;
	guest_nationality: string | null;
	adults: number | null;
	check_in_date: string;
	check_out_date: string;
	nights: number;
	status: string;
	booking_source: string | null;
	currency: string;
	gross_amount: number;
	platform_fee: number;
	bank_charges: number;
	total_amount: number;
	commission_base: number;
	agent_name: string | null;
	commission_rate: number;
	commission: number;
	paid_commission: number | null;
	payout_id: string | null;
	paid_on: string | null;
	payout_reference: string | null;
	agent_rate?: number;
}

interface Payout {
	id: string;
	paid_on: string;
	amount: number;
	method: string | null;
	reference: string | null;
	note: string | null;
}

type RowState =
	| "upcoming"
	| "pending"
	| "unpaid"
	| "paid"
	| "underpaid"
	| "overpaid";

interface Totals {
	count: number;
	gross: number;
	fees: number;
	bank: number;
	base: number;
	commission: number;
	paid: number;
}

const todayIso = new Date().toISOString().slice(0, 10);

// Not yet stayed: tentative, or a check-in still in the future.
const isUpcoming = (row: CommissionRow) =>
	row.status === "tentative" || row.check_in_date > todayIso;

// lastSettled: latest check-in that has been paid. Stays after it belong to the
// next settlement, so they are not counted as late.
const rowState = (row: CommissionRow, lastSettled: string | null): RowState => {
	if (row.paid_commission === null) {
		if (isUpcoming(row)) return "upcoming";
		if (lastSettled && row.check_in_date > lastSettled) return "pending";
		return "unpaid";
	}
	const diff = Number(row.commission) - Number(row.paid_commission);
	if (Math.abs(diff) < 0.05) return "paid";
	return diff > 0 ? "underpaid" : "overpaid";
};

const platformLabel = (row: CommissionRow) => {
	if (row.agent_name) return row.agent_name.replace(/^.*? - /, "");
	return row.booking_source || "—";
};

const emptyTotals = (): Totals => ({
	count: 0,
	gross: 0,
	fees: 0,
	bank: 0,
	base: 0,
	commission: 0,
	paid: 0,
});

const addTotals = (t: Totals, r: CommissionRow): Totals => ({
	count: t.count + 1,
	gross: t.gross + Number(r.gross_amount),
	fees: t.fees + Number(r.platform_fee),
	bank: t.bank + Number(r.bank_charges),
	base: t.base + Number(r.commission_base),
	commission: t.commission + Number(r.commission),
	paid: t.paid + Number(r.paid_commission || 0),
});

const STATE_STYLE: Record<RowState, string> = {
	paid: "bg-emerald-100 text-emerald-800 hover:bg-emerald-100",
	unpaid: "bg-rose-100 text-rose-800 hover:bg-rose-100",
	underpaid: "bg-amber-100 text-amber-800 hover:bg-amber-100",
	overpaid: "bg-sky-100 text-sky-800 hover:bg-sky-100",
	upcoming: "bg-muted text-muted-foreground hover:bg-muted",
	pending: "bg-violet-100 text-violet-800 hover:bg-violet-100",
};

interface EditForm {
	gross: string;
	fee: string;
	bank: string;
	rate: string;
}

const today = new Date();
const emptyPayForm = () => ({
	paid_on: todayIso,
	method: "bank_transfer",
	reference: "",
	note: "",
});

export default function CommissionManagement() {
	const { t } = useTranslation();
	const { tenant } = useAuth();
	const { selectedLocation, getSelectedLocationData } = useLocationContext();
	const queryClient = useQueryClient();
	const [from, setFrom] = useState(`${today.getFullYear() - 1}-12-01`);
	const [to, setTo] = useState(`${today.getFullYear() + 1}-12-31`);
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [payOpen, setPayOpen] = useState(false);
	const [payForm, setPayForm] = useState(emptyPayForm);
	const [payoutToDelete, setPayoutToDelete] = useState<Payout | null>(null);
	const [editRow, setEditRow] = useState<CommissionRow | null>(null);
	const [editForm, setEditForm] = useState<EditForm>({
		gross: "",
		fee: "",
		bank: "",
		rate: "",
	});
	const locationName = getSelectedLocationData()?.name || "";

	const {
		data: rows = [],
		isLoading,
		error,
	} = useQuery({
		queryKey: ["commission-report", tenant?.id, selectedLocation, from, to],
		enabled: Boolean(tenant?.id && selectedLocation && from && to),
		queryFn: async () => {
			const { data, error } = await (supabase as any).rpc(
				"get_commission_report",
				{ p_location_id: selectedLocation, p_from: from, p_to: to },
			);
			if (error) throw error;
			return (data || []) as CommissionRow[];
		},
	});

	const { data: payouts = [] } = useQuery({
		queryKey: ["commission-payouts", tenant?.id, selectedLocation],
		enabled: Boolean(tenant?.id && selectedLocation),
		queryFn: async () => {
			const { data, error } = await (supabase as any)
				.from("commission_payouts")
				.select("id, paid_on, amount, method, reference, note")
				.eq("tenant_id", tenant?.id)
				.eq("location_id", selectedLocation)
				.order("paid_on", { ascending: false });
			if (error) throw error;
			return (data || []) as Payout[];
		},
	});

	const refresh = () => {
		queryClient.invalidateQueries({ queryKey: ["commission-report"] });
		queryClient.invalidateQueries({ queryKey: ["commission-payouts"] });
	};

	const recordPayout = useMutation({
		mutationFn: async () => {
			const { error } = await (supabase as any).rpc(
				"record_commission_payout",
				{
					p_location_id: selectedLocation,
					p_paid_on: payForm.paid_on,
					p_reservation_ids: [...selected],
					p_method: payForm.method || null,
					p_reference: payForm.reference || null,
					p_note: payForm.note || null,
				},
			);
			if (error) throw error;
		},
		onSuccess: () => {
			toast.success(t("commissionManagement.paymentRecorded"));
			setSelected(new Set());
			setPayOpen(false);
			setPayForm(emptyPayForm());
			refresh();
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const deletePayout = useMutation({
		mutationFn: async (id: string) => {
			const { error } = await (supabase as any)
				.from("commission_payouts")
				.delete()
				.eq("id", id)
				.eq("tenant_id", tenant?.id);
			if (error) throw error;
		},
		onSuccess: () => {
			toast.success(t("commissionManagement.paymentDeleted"));
			setPayoutToDelete(null);
			refresh();
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const saveInputs = useMutation({
		mutationFn: async () => {
			if (!editRow) return;
			const rate = editForm.rate.trim();
			const defaultRate = Number(editRow.agent_rate ?? editRow.commission_rate);
			const { error } = await (supabase as any).rpc(
				"update_commission_inputs",
				{
					p_reservation_id: editRow.reservation_id,
					p_gross: Number(editForm.gross) || 0,
					p_platform_fee: Number(editForm.fee) || 0,
					p_bank_charges: Number(editForm.bank) || 0,
					p_commission_rate:
						rate === "" || Number(rate) === defaultRate ? null : Number(rate),
				},
			);
			if (error) throw error;
		},
		onSuccess: () => {
			toast.success(t("commissionManagement.inputsSaved"));
			setEditRow(null);
			refresh();
			queryClient.invalidateQueries({ queryKey: ["reservations"] });
		},
		onError: (e: Error) => toast.error(e.message),
	});

	const openEdit = (row: CommissionRow) => {
		setEditRow(row);
		setEditForm({
			gross: String(Number(row.gross_amount)),
			fee: String(Number(row.platform_fee)),
			bank: String(Number(row.bank_charges)),
			rate: String(Number(row.commission_rate)),
		});
	};

	const editNet = (Number(editForm.gross) || 0) - (Number(editForm.fee) || 0);
	const editBase = editNet - (Number(editForm.bank) || 0);
	const editCommission =
		Math.round(editBase * (Number(editForm.rate) || 0)) / 100;

	const currency = rows[0]?.currency || "LKR";
	const format = (value: number) =>
		new Intl.NumberFormat("en-LK", {
			minimumFractionDigits: 2,
			maximumFractionDigits: 2,
		}).format(value);

	const lastSettled = useMemo(
		() =>
			rows
				.filter((r) => r.paid_commission !== null)
				.reduce<string | null>(
					(max, r) =>
						max === null || r.check_in_date > max ? r.check_in_date : max,
					null,
				),
		[rows],
	);

	const summary = useMemo(() => {
		let due = emptyTotals();
		let upcoming = emptyTotals();
		let pending = emptyTotals();
		let unpaid = emptyTotals();
		const byPlatform = new Map<string, Totals & { rate: number }>();
		const byMonth = new Map<string, Totals>();

		for (const row of rows) {
			const state = rowState(row, lastSettled);
			if (state === "upcoming") {
				upcoming = addTotals(upcoming, row);
				continue;
			}
			if (state === "pending") {
				pending = addTotals(pending, row);
				continue;
			}
			due = addTotals(due, row);
			if (state === "unpaid") unpaid = addTotals(unpaid, row);

			const platform = platformLabel(row);
			const p = byPlatform.get(platform) || {
				...emptyTotals(),
				rate: Number(row.commission_rate),
			};
			byPlatform.set(platform, { ...addTotals(p, row), rate: p.rate });

			const month = row.check_in_date.slice(0, 7);
			byMonth.set(month, addTotals(byMonth.get(month) || emptyTotals(), row));
		}

		return { due, upcoming, pending, unpaid, byPlatform, byMonth };
	}, [rows, lastSettled]);

	const outstanding = summary.due.commission - summary.due.paid;
	const selectedRows = rows.filter((r) => selected.has(r.reservation_id));
	const selectedTotal = selectedRows.reduce(
		(a, r) => a + Number(r.commission),
		0,
	);
	const rates = [
		...new Map(rows.map((r) => [platformLabel(r), r.commission_rate])),
	];

	const toggle = (id: string, on: boolean) =>
		setSelected((prev) => {
			const next = new Set(prev);
			if (on) next.add(id);
			else next.delete(id);
			return next;
		});

	const exportExcel = async () => {
		try {
			await downloadCommissionWorkbook(
				rows.filter((r) => !isUpcoming(r)),
				{
					title: `${locationName.toUpperCase()} COMMISSION`,
					currency,
					fileName: `${locationName || "location"}-commission-${from}-to-${to}.xlsx`,
				},
			);
		} catch (e) {
			toast.error((e as Error).message);
		}
	};

	const monthName = (key: string) =>
		new Date(`${key}-01T00:00:00`).toLocaleDateString("en-GB", {
			month: "long",
			year: "numeric",
		});

	const stateLabel = (row: CommissionRow) => {
		const state = rowState(row, lastSettled);
		const diff = Number(row.commission) - Number(row.paid_commission || 0);
		if (state === "underpaid")
			return `${t("commissionManagement.state.underpaid")} ${format(diff)}`;
		if (state === "overpaid")
			return `${t("commissionManagement.state.overpaid")} ${format(-diff)}`;
		return t(`commissionManagement.state.${state}`);
	};

	const money = "text-right tabular-nums";

	return (
		<div className="max-w-full pb-20 w-full mx-auto p-2 lg:p-6 space-y-4 animate-fade-in">
			<Card>
				<CardHeader className="pb-3">
					<div className="flex flex-col lg:flex-row gap-4 lg:items-end justify-between">
						<div>
							<CardTitle className="flex items-center gap-2 text-base md:text-lg lg:text-xl">
								<Percent className="size-5" />
								{t("commissionManagement.title")}
							</CardTitle>
							<CardDescription>
								{t("commissionManagement.subtitle", {
									location: locationName,
								})}
							</CardDescription>
						</div>
						<div className="flex flex-wrap gap-3 items-end">
							<div className="space-y-1">
								<Label htmlFor="commission-from">
									{t("commissionManagement.from")}
								</Label>
								<Input
									id="commission-from"
									type="date"
									value={from}
									max={to}
									onChange={(e) => setFrom(e.target.value)}
								/>
							</div>
							<div className="space-y-1">
								<Label htmlFor="commission-to">
									{t("commissionManagement.to")}
								</Label>
								<Input
									id="commission-to"
									type="date"
									value={to}
									min={from}
									onChange={(e) => setTo(e.target.value)}
								/>
							</div>
							<Button
								variant="outline"
								onClick={exportExcel}
								disabled={rows.length === 0}
							>
								<FileSpreadsheet className="size-4 mr-2" />
								Excel
							</Button>
						</div>
					</div>
				</CardHeader>
			</Card>

			{error ? (
				<Card>
					<CardContent className="p-6 text-sm text-destructive">
						{(error as Error).message}
					</CardContent>
				</Card>
			) : isLoading ? (
				<div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
					<Skeleton className="h-28" />
					<Skeleton className="h-28" />
					<Skeleton className="h-28" />
					<Skeleton className="h-28" />
				</div>
			) : (
				<>
					<div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
						<Card>
							<CardHeader className="pb-2">
								<CardDescription>
									{t("commissionManagement.commissionDue")}
								</CardDescription>
								<CardTitle className="text-xl lg:text-2xl tabular-nums">
									{currency} {format(summary.due.commission)}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-xs text-muted-foreground">
								{t("commissionManagement.bookingsCount", {
									count: summary.due.count,
								})}
							</CardContent>
						</Card>
						<Card>
							<CardHeader className="pb-2">
								<CardDescription>
									{t("commissionManagement.paidToDate")}
								</CardDescription>
								<CardTitle className="text-xl lg:text-2xl tabular-nums text-emerald-700">
									{currency} {format(summary.due.paid)}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-xs text-muted-foreground">
								{t("commissionManagement.paymentsCount", {
									count: payouts.length,
								})}
							</CardContent>
						</Card>
						<Card>
							<CardHeader className="pb-2">
								<CardDescription>
									{t("commissionManagement.outstanding")}
								</CardDescription>
								<CardTitle className="text-xl lg:text-2xl tabular-nums text-rose-700">
									{currency} {format(outstanding)}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-xs text-muted-foreground">
								{t("commissionManagement.unpaidCount", {
									count: summary.unpaid.count,
									amount: `${currency} ${format(summary.unpaid.commission)}`,
								})}
							</CardContent>
						</Card>
						<Card>
							<CardHeader className="pb-2">
								<CardDescription>
									{t("commissionManagement.nextSettlement")}
								</CardDescription>
								<CardTitle className="text-xl lg:text-2xl tabular-nums text-violet-700">
									{currency} {format(summary.pending.commission)}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-xs text-muted-foreground">
								{t("commissionManagement.nextSettlementHint", {
									count: summary.pending.count,
									date: lastSettled || "—",
									upcomingCount: summary.upcoming.count,
									upcoming: `${currency} ${format(summary.upcoming.commission)}`,
								})}
							</CardContent>
						</Card>
					</div>

					<Card>
						<CardHeader className="pb-2">
							<CardTitle className="text-base">
								{t("commissionManagement.howTitle")}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-sm space-y-2">
							<p className="font-mono text-xs sm:text-sm bg-muted rounded p-3">
								{t("commissionManagement.formula")}
							</p>
							<ul className="list-disc pl-5 text-muted-foreground space-y-1">
								<li>{t("commissionManagement.howGross")}</li>
								<li>{t("commissionManagement.howFee")}</li>
								<li>{t("commissionManagement.howBank")}</li>
							</ul>
							<div className="flex flex-wrap gap-2 pt-1">
								{rates.map(([platform, rate]) => (
									<Badge key={platform} variant="outline">
										{platform}: {Number(rate)}%
									</Badge>
								))}
							</div>
						</CardContent>
					</Card>

					<Card>
						<CardContent className="p-2 lg:p-4">
							<Tabs defaultValue="bookings">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<TabsList>
										<TabsTrigger value="bookings">
											{t("commissionManagement.byBooking")}
										</TabsTrigger>
										<TabsTrigger value="months">
											{t("commissionManagement.byMonth")}
										</TabsTrigger>
										<TabsTrigger value="platforms">
											{t("commissionManagement.byPlatform")}
										</TabsTrigger>
										<TabsTrigger value="payments">
											{t("commissionManagement.payments")}
										</TabsTrigger>
									</TabsList>
									<Button
										size="sm"
										disabled={selected.size === 0}
										onClick={() => setPayOpen(true)}
									>
										<Wallet className="size-4 mr-2" />
										{t("commissionManagement.markPaid", {
											count: selected.size,
										})}
									</Button>
								</div>

								<TabsContent value="bookings">
									<div className="overflow-x-auto">
										<Table>
											<TableHeader>
												<TableRow>
													<TableHead className="w-8" />
													<TableHead>
														{t("commissionManagement.guest")}
													</TableHead>
													<TableHead>
														{t("commissionManagement.dates")}
													</TableHead>
													<TableHead>
														{t("commissionManagement.platform")}
													</TableHead>
													<TableHead className="text-right">
														{t("commissionManagement.gross")}
													</TableHead>
													<TableHead className="text-right">
														{t("commissionManagement.platformFee")}
													</TableHead>
													<TableHead className="text-right">
														{t("commissionManagement.bankCharges")}
													</TableHead>
													<TableHead className="text-right">
														{t("commissionManagement.net")}
													</TableHead>
													<TableHead className="text-right">
														{t("commissionManagement.rate")}
													</TableHead>
													<TableHead className="text-right">
														{t("commissionManagement.commission")}
													</TableHead>
													<TableHead>
														{t("commissionManagement.status")}
													</TableHead>
													<TableHead className="w-10" />
												</TableRow>
											</TableHeader>
											<TableBody>
												{rows.map((r) => {
													const state = rowState(r, lastSettled);
													return (
														<TableRow
															key={r.reservation_id}
															className={
																state === "upcoming"
																	? "text-muted-foreground"
																	: ""
															}
														>
															<TableCell>
																{(state === "unpaid" ||
																	state === "pending" ||
																	state === "upcoming") && (
																	<Checkbox
																		checked={selected.has(r.reservation_id)}
																		onCheckedChange={(v) =>
																			toggle(r.reservation_id, v === true)
																		}
																		aria-label={t(
																			"commissionManagement.select",
																		)}
																	/>
																)}
															</TableCell>
															<TableCell>
																<div className="font-medium">
																	{r.guest_name}
																</div>
																<div className="text-xs text-muted-foreground">
																	{r.reservation_number}
																</div>
															</TableCell>
															<TableCell className="whitespace-nowrap">
																{r.check_in_date} → {r.check_out_date}
																<div className="text-xs text-muted-foreground">
																	{t("commissionManagement.nights", {
																		count: r.nights,
																	})}
																</div>
															</TableCell>
															<TableCell>{platformLabel(r)}</TableCell>
															<TableCell className={money}>
																{format(Number(r.gross_amount))}
															</TableCell>
															<TableCell className={money}>
																{format(Number(r.platform_fee))}
															</TableCell>
															<TableCell className={money}>
																{format(Number(r.bank_charges))}
															</TableCell>
															<TableCell className={money}>
																{format(Number(r.commission_base))}
															</TableCell>
															<TableCell className={money}>
																{Number(r.commission_rate)}%
															</TableCell>
															<TableCell className={`${money} font-medium`}>
																{format(Number(r.commission))}
															</TableCell>
															<TableCell>
																<Badge className={STATE_STYLE[state]}>
																	{stateLabel(r)}
																</Badge>
																{r.paid_on && (
																	<div className="text-xs text-muted-foreground mt-1">
																		{r.paid_on}
																	</div>
																)}
															</TableCell>
															<TableCell>
																<Button
																	variant="ghost"
																	size="icon"
																	onClick={() => openEdit(r)}
																	aria-label={t(
																		"commissionManagement.editInputs",
																	)}
																	title={t("commissionManagement.editInputs")}
																>
																	<Pencil className="size-4" />
																</Button>
															</TableCell>
														</TableRow>
													);
												})}
											</TableBody>
										</Table>
									</div>
								</TabsContent>

								<TabsContent value="months">
									<Table>
										<TableHeader>
											<TableRow>
												<TableHead>{t("commissionManagement.month")}</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.bookings")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.net")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.commission")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.paid")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.balance")}
												</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{[...summary.byMonth.entries()].map(([month, m]) => (
												<TableRow key={month}>
													<TableCell>{monthName(month)}</TableCell>
													<TableCell className={money}>{m.count}</TableCell>
													<TableCell className={money}>
														{format(m.base)}
													</TableCell>
													<TableCell className={`${money} font-medium`}>
														{format(m.commission)}
													</TableCell>
													<TableCell className={money}>
														{format(m.paid)}
													</TableCell>
													<TableCell className={money}>
														{format(m.commission - m.paid)}
													</TableCell>
												</TableRow>
											))}
										</TableBody>
										<TableFooter>
											<TableRow>
												<TableCell>{t("commissionManagement.total")}</TableCell>
												<TableCell className={money}>
													{summary.due.count}
												</TableCell>
												<TableCell className={money}>
													{format(summary.due.base)}
												</TableCell>
												<TableCell className={money}>
													{format(summary.due.commission)}
												</TableCell>
												<TableCell className={money}>
													{format(summary.due.paid)}
												</TableCell>
												<TableCell className={money}>
													{format(outstanding)}
												</TableCell>
											</TableRow>
										</TableFooter>
									</Table>
								</TabsContent>

								<TabsContent value="platforms">
									<Table>
										<TableHeader>
											<TableRow>
												<TableHead>
													{t("commissionManagement.platform")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.rate")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.bookings")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.gross")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.platformFee")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.bankCharges")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.net")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.commission")}
												</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{[...summary.byPlatform.entries()].map(
												([platform, p]) => (
													<TableRow key={platform}>
														<TableCell>{platform}</TableCell>
														<TableCell className={money}>{p.rate}%</TableCell>
														<TableCell className={money}>{p.count}</TableCell>
														<TableCell className={money}>
															{format(p.gross)}
														</TableCell>
														<TableCell className={money}>
															{format(p.fees)}
														</TableCell>
														<TableCell className={money}>
															{format(p.bank)}
														</TableCell>
														<TableCell className={money}>
															{format(p.base)}
														</TableCell>
														<TableCell className={`${money} font-medium`}>
															{format(p.commission)}
														</TableCell>
													</TableRow>
												),
											)}
										</TableBody>
									</Table>
								</TabsContent>

								<TabsContent value="payments">
									<Table>
										<TableHeader>
											<TableRow>
												<TableHead>
													{t("commissionManagement.paidOn")}
												</TableHead>
												<TableHead>
													{t("commissionManagement.reference")}
												</TableHead>
												<TableHead>
													{t("commissionManagement.method")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.amount")}
												</TableHead>
												<TableHead className="w-10" />
											</TableRow>
										</TableHeader>
										<TableBody>
											{payouts.length === 0 && (
												<TableRow>
													<TableCell
														colSpan={5}
														className="text-center text-muted-foreground"
													>
														{t("commissionManagement.noPayments")}
													</TableCell>
												</TableRow>
											)}
											{payouts.map((p) => (
												<TableRow key={p.id}>
													<TableCell className="whitespace-nowrap">
														{p.paid_on}
													</TableCell>
													<TableCell>
														<div>{p.reference || "—"}</div>
														{p.note && (
															<div className="text-xs text-muted-foreground">
																{p.note}
															</div>
														)}
													</TableCell>
													<TableCell>{p.method || "—"}</TableCell>
													<TableCell className={`${money} font-medium`}>
														{format(Number(p.amount))}
													</TableCell>
													<TableCell>
														<Button
															variant="ghost"
															size="icon"
															onClick={() => setPayoutToDelete(p)}
															aria-label={t(
																"commissionManagement.deletePayment",
															)}
														>
															<Trash2 className="size-4" />
														</Button>
													</TableCell>
												</TableRow>
											))}
										</TableBody>
									</Table>
								</TabsContent>
							</Tabs>
						</CardContent>
					</Card>
				</>
			)}

			<Dialog open={payOpen} onOpenChange={setPayOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle className="flex items-center gap-2">
							<CheckCircle2 className="size-5" />
							{t("commissionManagement.recordPayment")}
						</DialogTitle>
						<DialogDescription>
							{t("commissionManagement.recordPaymentHint", {
								count: selected.size,
								amount: `${currency} ${format(selectedTotal)}`,
							})}
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-3">
						<ul className="text-sm max-h-40 overflow-y-auto border rounded p-2 space-y-1">
							{selectedRows.map((r) => (
								<li
									key={r.reservation_id}
									className="flex justify-between gap-2"
								>
									<span>
										{r.guest_name} ({r.check_in_date})
									</span>
									<span className="tabular-nums">
										{format(Number(r.commission))}
									</span>
								</li>
							))}
						</ul>
						<div className="grid grid-cols-2 gap-3">
							<div className="space-y-1">
								<Label htmlFor="pay-date">
									{t("commissionManagement.paidOn")}
								</Label>
								<Input
									id="pay-date"
									type="date"
									value={payForm.paid_on}
									onChange={(e) =>
										setPayForm({ ...payForm, paid_on: e.target.value })
									}
								/>
							</div>
							<div className="space-y-1">
								<Label htmlFor="pay-method">
									{t("commissionManagement.method")}
								</Label>
								<Input
									id="pay-method"
									value={payForm.method}
									onChange={(e) =>
										setPayForm({ ...payForm, method: e.target.value })
									}
								/>
							</div>
						</div>
						<div className="space-y-1">
							<Label htmlFor="pay-ref">
								{t("commissionManagement.reference")}
							</Label>
							<Input
								id="pay-ref"
								value={payForm.reference}
								onChange={(e) =>
									setPayForm({ ...payForm, reference: e.target.value })
								}
							/>
						</div>
						<div className="space-y-1">
							<Label htmlFor="pay-note">{t("commissionManagement.note")}</Label>
							<Textarea
								id="pay-note"
								rows={2}
								value={payForm.note}
								onChange={(e) =>
									setPayForm({ ...payForm, note: e.target.value })
								}
							/>
						</div>
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setPayOpen(false)}>
							{t("common.cancel")}
						</Button>
						<Button
							onClick={() => recordPayout.mutate()}
							disabled={recordPayout.isPending || !payForm.paid_on}
						>
							{t("commissionManagement.save")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<Dialog
				open={editRow !== null}
				onOpenChange={(o) => !o && setEditRow(null)}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle className="flex items-center gap-2">
							<Pencil className="size-5" />
							{t("commissionManagement.editInputs")}
						</DialogTitle>
						<DialogDescription>
							{editRow
								? `${editRow.guest_name} · ${editRow.check_in_date} → ${editRow.check_out_date} · ${platformLabel(editRow)}`
								: ""}
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-3">
						<div className="grid grid-cols-2 gap-3">
							<div className="space-y-1">
								<Label htmlFor="edit-gross">
									{t("commissionManagement.gross")}
								</Label>
								<Input
									id="edit-gross"
									type="number"
									min="0"
									step="0.01"
									value={editForm.gross}
									onChange={(e) =>
										setEditForm({ ...editForm, gross: e.target.value })
									}
								/>
							</div>
							<div className="space-y-1">
								<Label htmlFor="edit-fee">
									{t("commissionManagement.platformFee")}
								</Label>
								<Input
									id="edit-fee"
									type="number"
									min="0"
									step="0.01"
									value={editForm.fee}
									onChange={(e) =>
										setEditForm({ ...editForm, fee: e.target.value })
									}
								/>
							</div>
							<div className="space-y-1">
								<Label htmlFor="edit-bank">
									{t("commissionManagement.bankCharges")}
								</Label>
								<Input
									id="edit-bank"
									type="number"
									min="0"
									step="0.01"
									value={editForm.bank}
									onChange={(e) =>
										setEditForm({ ...editForm, bank: e.target.value })
									}
								/>
							</div>
							<div className="space-y-1">
								<Label htmlFor="edit-rate">
									{t("commissionManagement.rate")} (%)
								</Label>
								<Input
									id="edit-rate"
									type="number"
									min="0"
									max="100"
									step="0.01"
									value={editForm.rate}
									onChange={(e) =>
										setEditForm({ ...editForm, rate: e.target.value })
									}
								/>
								<p className="text-xs text-muted-foreground">
									{t("commissionManagement.defaultRate", {
										rate: Number(
											editRow?.agent_rate ?? editRow?.commission_rate ?? 0,
										),
									})}
								</p>
							</div>
						</div>
						<div className="rounded border p-3 text-sm space-y-1 tabular-nums">
							<div className="flex justify-between">
								<span>{t("commissionManagement.netToProperty")}</span>
								<span>
									{currency} {format(editNet)}
								</span>
							</div>
							<div className="flex justify-between">
								<span>{t("commissionManagement.base")}</span>
								<span>
									{currency} {format(editBase)}
								</span>
							</div>
							<div className="flex justify-between font-medium">
								<span>{t("commissionManagement.commission")}</span>
								<span>
									{currency} {format(editCommission)}
								</span>
							</div>
							{editRow?.paid_commission !== null &&
								editRow?.paid_commission !== undefined && (
									<div className="flex justify-between text-muted-foreground">
										<span>{t("commissionManagement.alreadyPaid")}</span>
										<span>
											{currency} {format(Number(editRow.paid_commission))}
										</span>
									</div>
								)}
						</div>
						<p className="text-xs text-muted-foreground">
							{t("commissionManagement.editInputsHint")}
						</p>
					</div>
					<DialogFooter>
						<Button variant="outline" onClick={() => setEditRow(null)}>
							{t("common.cancel")}
						</Button>
						<Button
							onClick={() => saveInputs.mutate()}
							disabled={
								saveInputs.isPending || editForm.gross === "" || editBase < 0
							}
						>
							{t("commissionManagement.save")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			<AlertDialog
				open={payoutToDelete !== null}
				onOpenChange={(o) => !o && setPayoutToDelete(null)}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{t("commissionManagement.deletePayment")}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{t("commissionManagement.deletePaymentHint", {
								date: payoutToDelete?.paid_on,
								amount: payoutToDelete
									? `${currency} ${format(Number(payoutToDelete.amount))}`
									: "",
							})}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
						<AlertDialogAction
							onClick={() =>
								payoutToDelete && deletePayout.mutate(payoutToDelete.id)
							}
						>
							{t("commissionManagement.delete")}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
