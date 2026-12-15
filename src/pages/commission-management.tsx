import { useQuery } from "@tanstack/react-query";
import { Download, Percent } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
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
import { useAuth } from "@/context/auth-context";
import { useLocationContext } from "@/context/location-context";
import { supabase } from "@/integrations/supabase/client";

interface CommissionRow {
	reservation_id: string;
	reservation_number: string | null;
	guest_name: string;
	check_in_date: string;
	check_out_date: string;
	nights: number;
	status: string;
	booking_source: string | null;
	currency: string;
	earnings: number;
	agent_name: string | null;
	commission_rate: number;
	commission: number;
	paid_amount: number | null;
}

interface Totals {
	count: number;
	earnings: number;
	commission: number;
}

const todayIso = new Date().toISOString().slice(0, 10);

// Not yet stayed: tentative, or a check-in still in the future.
const isUpcoming = (row: CommissionRow) =>
	row.status === "tentative" || row.check_in_date > todayIso;

const platformLabel = (row: CommissionRow) => {
	if (row.agent_name) return row.agent_name.replace(/^.*? - /, "");
	return row.booking_source || "—";
};

const addTotals = (totals: Totals, row: CommissionRow): Totals => ({
	count: totals.count + 1,
	earnings: totals.earnings + Number(row.earnings),
	commission: totals.commission + Number(row.commission),
});

const emptyTotals = (): Totals => ({ count: 0, earnings: 0, commission: 0 });

const today = new Date();

export default function CommissionManagement() {
	const { t } = useTranslation();
	const { tenant } = useAuth();
	const { selectedLocation, getSelectedLocationData } = useLocationContext();
	const [from, setFrom] = useState(`${today.getFullYear() - 1}-12-01`);
	const [to, setTo] = useState(`${today.getFullYear() + 1}-12-31`);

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

	const currency = rows[0]?.currency || "LKR";
	const format = (value: number) =>
		new Intl.NumberFormat("en-LK", {
			minimumFractionDigits: 2,
			maximumFractionDigits: 2,
		}).format(value);

	const { earned, upcoming, byPlatform, byMonth } = useMemo(() => {
		let earned = emptyTotals();
		let upcoming = emptyTotals();
		const byPlatform = new Map<string, Totals & { rate: number }>();
		const byMonth = new Map<string, Totals>();

		for (const row of rows) {
			if (isUpcoming(row)) {
				upcoming = addTotals(upcoming, row);
				continue;
			}
			earned = addTotals(earned, row);

			const platform = platformLabel(row);
			const p = byPlatform.get(platform) || {
				...emptyTotals(),
				rate: Number(row.commission_rate),
			};
			byPlatform.set(platform, { ...addTotals(p, row), rate: p.rate });

			const month = row.check_in_date.slice(0, 7);
			byMonth.set(month, addTotals(byMonth.get(month) || emptyTotals(), row));
		}

		return { earned, upcoming, byPlatform, byMonth };
	}, [rows]);

	const exportCsv = () => {
		const header = [
			"Reservation",
			"Guest",
			"Check-in",
			"Check-out",
			"Nights",
			"Platform",
			"Status",
			`Earnings (${currency})`,
			"Rate %",
			`Commission (${currency})`,
		];
		const lines = rows.map((r) =>
			[
				r.reservation_number || "",
				r.guest_name,
				r.check_in_date,
				r.check_out_date,
				r.nights,
				platformLabel(r),
				r.status,
				Number(r.earnings).toFixed(2),
				Number(r.commission_rate),
				Number(r.commission).toFixed(2),
			]
				.map((v) => `"${String(v).replace(/"/g, '""')}"`)
				.join(","),
		);
		const blob = new Blob([[header.join(","), ...lines].join("\n")], {
			type: "text/csv;charset=utf-8",
		});
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `commission-${getSelectedLocationData()?.name || "location"}-${from}-to-${to}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	};

	const monthName = (key: string) =>
		new Date(`${key}-01T00:00:00`).toLocaleDateString("en-GB", {
			month: "long",
			year: "numeric",
		});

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
									location: getSelectedLocationData()?.name || "",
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
								onClick={exportCsv}
								disabled={rows.length === 0}
							>
								<Download className="size-4 mr-2" />
								CSV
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
				<div className="grid gap-4 md:grid-cols-3">
					<Skeleton className="h-28" />
					<Skeleton className="h-28" />
					<Skeleton className="h-28" />
				</div>
			) : (
				<>
					<div className="grid gap-4 md:grid-cols-3">
						<Card>
							<CardHeader className="pb-2">
								<CardDescription>
									{t("commissionManagement.earnings")}
								</CardDescription>
								<CardTitle className="text-2xl tabular-nums">
									{currency} {format(earned.earnings)}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-xs text-muted-foreground">
								{t("commissionManagement.bookingsCount", {
									count: earned.count,
								})}
							</CardContent>
						</Card>
						<Card>
							<CardHeader className="pb-2">
								<CardDescription>
									{t("commissionManagement.commission")}
								</CardDescription>
								<CardTitle className="text-2xl tabular-nums">
									{currency} {format(earned.commission)}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-xs text-muted-foreground">
								{t("commissionManagement.completedOnly")}
							</CardContent>
						</Card>
						<Card>
							<CardHeader className="pb-2">
								<CardDescription>
									{t("commissionManagement.upcoming")}
								</CardDescription>
								<CardTitle className="text-2xl tabular-nums">
									{currency} {format(upcoming.commission)}
								</CardTitle>
							</CardHeader>
							<CardContent className="text-xs text-muted-foreground">
								{t("commissionManagement.upcomingHint", {
									count: upcoming.count,
									amount: `${currency} ${format(upcoming.earnings)}`,
								})}
							</CardContent>
						</Card>
					</div>

					<Card>
						<CardContent className="p-2 lg:p-4">
							<Tabs defaultValue="months">
								<TabsList>
									<TabsTrigger value="months">
										{t("commissionManagement.byMonth")}
									</TabsTrigger>
									<TabsTrigger value="platforms">
										{t("commissionManagement.byPlatform")}
									</TabsTrigger>
									<TabsTrigger value="bookings">
										{t("commissionManagement.byBooking")}
									</TabsTrigger>
								</TabsList>

								<TabsContent value="months">
									<Table>
										<TableHeader>
											<TableRow>
												<TableHead>{t("commissionManagement.month")}</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.bookings")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.earnings")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.commission")}
												</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{[...byMonth.entries()].map(([month, m]) => (
												<TableRow key={month}>
													<TableCell>{monthName(month)}</TableCell>
													<TableCell className="text-right tabular-nums">
														{m.count}
													</TableCell>
													<TableCell className="text-right tabular-nums">
														{format(m.earnings)}
													</TableCell>
													<TableCell className="text-right tabular-nums font-medium">
														{format(m.commission)}
													</TableCell>
												</TableRow>
											))}
										</TableBody>
										<TableFooter>
											<TableRow>
												<TableCell>{t("commissionManagement.total")}</TableCell>
												<TableCell className="text-right tabular-nums">
													{earned.count}
												</TableCell>
												<TableCell className="text-right tabular-nums">
													{format(earned.earnings)}
												</TableCell>
												<TableCell className="text-right tabular-nums">
													{format(earned.commission)}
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
													{t("commissionManagement.earnings")}
												</TableHead>
												<TableHead className="text-right">
													{t("commissionManagement.commission")}
												</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{[...byPlatform.entries()].map(([platform, p]) => (
												<TableRow key={platform}>
													<TableCell>{platform}</TableCell>
													<TableCell className="text-right tabular-nums">
														{p.rate}%
													</TableCell>
													<TableCell className="text-right tabular-nums">
														{p.count}
													</TableCell>
													<TableCell className="text-right tabular-nums">
														{format(p.earnings)}
													</TableCell>
													<TableCell className="text-right tabular-nums font-medium">
														{format(p.commission)}
													</TableCell>
												</TableRow>
											))}
										</TableBody>
									</Table>
								</TabsContent>

								<TabsContent value="bookings">
									<div className="overflow-x-auto">
										<Table>
											<TableHeader>
												<TableRow>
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
														{t("commissionManagement.earnings")}
													</TableHead>
													<TableHead className="text-right">
														{t("commissionManagement.rate")}
													</TableHead>
													<TableHead className="text-right">
														{t("commissionManagement.commission")}
													</TableHead>
												</TableRow>
											</TableHeader>
											<TableBody>
												{rows.map((r) => (
													<TableRow
														key={r.reservation_id}
														className={
															isUpcoming(r) ? "text-muted-foreground" : ""
														}
													>
														<TableCell>
															<div className="font-medium">{r.guest_name}</div>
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
														<TableCell>
															{platformLabel(r)}
															{isUpcoming(r) && (
																<Badge variant="outline" className="ml-2">
																	{t("commissionManagement.upcomingBadge")}
																</Badge>
															)}
														</TableCell>
														<TableCell className="text-right tabular-nums">
															{format(Number(r.earnings))}
														</TableCell>
														<TableCell className="text-right tabular-nums">
															{Number(r.commission_rate)}%
														</TableCell>
														<TableCell className="text-right tabular-nums font-medium">
															{format(Number(r.commission))}
														</TableCell>
													</TableRow>
												))}
											</TableBody>
										</Table>
									</div>
								</TabsContent>
							</Tabs>
						</CardContent>
					</Card>
				</>
			)}
		</div>
	);
}
