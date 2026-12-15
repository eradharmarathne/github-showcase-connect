import { motion } from "framer-motion";
import { LanguagesIcon } from "lucide-react";
import { useState } from "react";
import { useLoadingTimeout } from "@/hooks/use-loading-timeout";
import { LoadingTimeoutCard } from "../routing/loading-timeout-card";
import { BookingNotifications } from "@/components/notifications/booking-notifications";
import { useTranslation } from "react-i18next";
import { Outlet, useLocation } from "react-router";
import LanguageDropdown from "@/components/common/dropdown-language";
import ProfileDropdown from "@/components/common/dropdown-profile";
import FullscreenToggle from "@/components/common/fullscreen-toggle";
import ProfileAvatarButton from "@/components/common/profile-avatar-button";
import ThemeSwitcher from "@/components/common/theme-switcher";
import { AppSidebar } from "@/components/shared/app-sidebar";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { MobileBottomNav } from "@/components/ui/mobile-bottom-nav";
import { Separator } from "@/components/ui/separator";
import {
	SidebarInset,
	SidebarProvider,
	SidebarTrigger,
} from "@/components/ui/sidebar";
import { useAuth } from "@/context/auth-context";
import { useLocationContext } from "@/context/location-context";
import { useIsMobile } from "@/hooks/use-mobile";
import { usePermissions } from "@/hooks/use-permissions";
import { RouteLoadingState } from "../routing/route-loading-state";

export function Layout() {
	const isMobile = useIsMobile();
	const location = useLocation();
	const { t } = useTranslation();
	const { loading, profileLoading, tenantLoading } = useAuth();
	const { loading: locationsLoading } = useLocationContext();
	const { loading: permissionsLoading } = usePermissions();
	const isPageContextLoading =
		loading ||
		profileLoading ||
		tenantLoading ||
		locationsLoading ||
		permissionsLoading;
	const timedOut = useLoadingTimeout(isPageContextLoading);
	const [forceContinue, setForceContinue] = useState(false);

	// Get page title based on current route
	const getPageTitle = () => {
		const path = location.pathname;
		const searchParams = new URLSearchParams(location.search);

		switch (path) {
			case "/dashboard":
				return t("pageTitle.dashboard");
			case "/calendar":
				return t("pageTitle.calendar");
			case "/reservations":
				return t("pageTitle.reservations");
			case "/expense":
				return t("pageTitle.expense");
			case "/accounts":
				return t("pageTitle.accounts");
			case "/payments/new":
				return t("pageTitle.paymentForm");
			case "/reports": {
				const tab = searchParams.get("tab");
				switch (tab) {
					case "comprehensive":
						return t("pageTitle.comprehensiveReports");
					case "accounts":
						return t("pageTitle.accountReports");
					case "commission":
						return t("pageTitle.commissionReports");
					case "balance":
						return t("pageTitle.balanceSheet");
					case "enhanced":
						return t("pageTitle.enhancedFinancialReports");
					default:
						return t("pageTitle.reports");
				}
			}
			case "/financial-reports":
				return t("pageTitle.financialReports");
			case "/commission-management":
				return t("pageTitle.commissionManagement");
			case "/users":
				return t("pageTitle.users");
			case "/settings":
				return t("pageTitle.settings");
			case "/master-files": {
				const masterTab = searchParams.get("tab");
				switch (masterTab) {
					case "locations":
						return t("pageTitle.masterFilesLocations");
					case "rooms":
						return t("pageTitle.masterFilesRooms");
					case "guides":
						return t("pageTitle.masterFilesGuides");
					case "agents":
						return t("pageTitle.masterFilesAgents");
					case "commissions":
						return t("pageTitle.masterFilesCommissions");
					default:
						return t("pageTitle.masterFiles");
				}
			}
			case "/rooms":
				return t("pageTitle.masterFilesRooms");
			case "/room-management":
				return t("pageTitle.roomManagement");
			case "/booking-channels":
				return t("pageTitle.bookingChannels");
			default:
				if (path.startsWith("/reservations/")) {
					return t("pageTitle.reservationDetails");
				}
				return t("pageTitle.hotelManagement");
		}
	};

	return (
		<SidebarProvider>
			<AppSidebar />
			<SidebarInset>
				{/* Header */}
				<header className="bg-card sticky w-full top-0 z-10 border-b">
					<div className="mx-auto flex w-full items-center justify-between gap-6 px-4 sm:px-6 md:px-8 py-2 sm:py-3">
						<div className="flex items-center gap-2 px-0 sm:px-2 md:px-4">
							<SidebarTrigger className="-ml-1" />
							<Separator orientation="vertical" className="mr-2 h-4" />
							<Breadcrumb>
								<BreadcrumbList>
									<BreadcrumbItem className="hidden md:block">
										<BreadcrumbLink href="/dashboard">
											<span>{t("breadcrumb.home")}</span>
										</BreadcrumbLink>
									</BreadcrumbItem>
									<BreadcrumbSeparator className="hidden md:block" />
									<BreadcrumbItem>
										<BreadcrumbPage className="text-md font-normal">
											{getPageTitle()}
										</BreadcrumbPage>
									</BreadcrumbItem>
								</BreadcrumbList>
							</Breadcrumb>
						</div>
						<div className="flex items-center gap-1.5">
							<BookingNotifications />
							<FullscreenToggle />
							<ThemeSwitcher />
							<LanguageDropdown
								trigger={
									<Button variant="ghost" size="icon">
										<LanguagesIcon />
									</Button>
								}
							/>
							<ProfileDropdown trigger={<ProfileAvatarButton />} />
						</div>
					</div>
				</header>

				{/* Main Content */}
				<div
					className={`flex flex-1 flex-col gap-4 px-0 sm:px-4 md:px-6 pt-0 ${isMobile ? "pb-24" : ""}`}
				>
					{isPageContextLoading && !forceContinue ? (
						timedOut ? (
							<LoadingTimeoutCard onContinue={() => setForceContinue(true)} />
						) : (
							<RouteLoadingState message="Loading page data..." />
						)
					) : (
						<motion.div
							key={location.pathname}
							initial={{ opacity: 0, y: 10 }}
							animate={{ opacity: 1, y: 0 }}
							transition={{ duration: 0.35, ease: [0.22, 1, 0.36, 1] as const }}
							className="flex flex-1 flex-col gap-4"
						>
							<Outlet />
						</motion.div>
					)}
				</div>
			</SidebarInset>

			{/* Mobile Bottom Navigation */}
			{isMobile && <MobileBottomNav />}
		</SidebarProvider>
	);
}
