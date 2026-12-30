export function friendlyBookingDbError(message: string): string {
  const text = message.toLowerCase();
  if (text.includes("bookings_no_double_booking") || text.includes("exclusion")) {
    return "That time was just taken.";
  }
  if (text.includes("opening_hours_no_overlap")) {
    return "Those opening hours overlap. Adjust the times and save again.";
  }
  if (text.includes("opening_hours_closes_after_opens")) {
    return "Closing time must be after opening time.";
  }
  if (text.includes("services_deposit_value_check") || text.includes("deposit")) {
    return "Check the deposit: a free service cannot take a deposit, and a deposit must be between 1p and the full price.";
  }
  if (text.includes("duration_minutes")) {
    return "Duration must be between 5 and 720 minutes.";
  }
  if (text.includes("buffer_minutes")) {
    return "The gap after a booking must be between 0 and 240 minutes.";
  }
  if (text.includes("booking_slot_step_minutes")) {
    return "Slot step must be 5, 10, 15, 20, 30 or 60 minutes.";
  }
  if (text.includes("booking_max_advance")) {
    return "How far ahead customers can book must be between 1 and 365 days.";
  }
  if (text.includes("booking_min_notice")) {
    return "Minimum notice cannot be negative.";
  }
  return message;
}
