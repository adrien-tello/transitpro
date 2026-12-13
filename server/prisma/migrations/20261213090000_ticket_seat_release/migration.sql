-- Booking: a cancelled or unpaid ticket gives its seat back (seatNumber null), so the seat can be sold again
-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN     "releasedSeat" INTEGER,
ALTER COLUMN "seatNumber" DROP NOT NULL;

