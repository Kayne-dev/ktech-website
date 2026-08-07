import type { Metadata } from "next";
import RoomBooking from "@/components/RoomBooking";

export const metadata: Metadata = {
  title: "Meeting Room Booking · The Nextier",
  description: "Conflict-safe meeting room booking on Microsoft 365",
  robots: "noindex, nofollow",
};

export default function RoomsPage() {
  return <RoomBooking />;
}
