import { FileCheck2, Paperclip } from "lucide-react";
import { useState } from "react";
import { parseIdPhotos } from "@/components/media/id-photo-upload";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { ReservationIdDocuments } from "./reservation-id-documents";

interface QuickPassportButtonProps {
	reservationId: string;
	guestName?: string;
	photos?: unknown;
	compact?: boolean;
}

/** Shows whether passport/ID documents exist and opens a quick view/attach dialog. */
export function QuickPassportButton({
	reservationId,
	guestName,
	photos,
	compact = true,
}: QuickPassportButtonProps) {
	const [open, setOpen] = useState(false);
	const [count, setCount] = useState(() => parseIdPhotos(photos).length);
	const has = count > 0;

	return (
		<>
			<Button
				variant="ghost"
				size="sm"
				title={has ? `Passport / ID (${count})` : "Attach passport / ID"}
				aria-label={has ? "View passport / ID" : "Attach passport / ID"}
				onClick={(e) => {
					e.stopPropagation();
					setOpen(true);
				}}
				className={
					compact
						? `h-7 px-1.5 gap-1 ${has ? "text-emerald-600 hover:bg-emerald-50" : "text-amber-600 hover:bg-amber-50"}`
						: `h-8 gap-1 ${has ? "text-emerald-600" : "text-amber-600"}`
				}
			>
				{has ? (
					<FileCheck2 className="h-3.5 w-3.5" />
				) : (
					<Paperclip className="h-3.5 w-3.5" />
				)}
				<span className="text-xs">{has ? count : "Attach"}</span>
			</Button>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent
					className="max-w-2xl max-h-[90vh] overflow-y-auto"
					onClick={(e) => e.stopPropagation()}
				>
					<DialogHeader>
						<DialogTitle>Passport / ID Documents</DialogTitle>
						<DialogDescription>
							{guestName ? `${guestName} — ` : ""}Uploads save straight to the
							reservation.
						</DialogDescription>
					</DialogHeader>
					{open && (
						<ReservationIdDocuments
							reservationId={reservationId}
							onChange={(p) => setCount(p.length)}
						/>
					)}
				</DialogContent>
			</Dialog>
		</>
	);
}
