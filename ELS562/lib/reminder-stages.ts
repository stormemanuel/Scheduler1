export const arrivalReminderTemplate = "Hello {first_name}, your shift for {show_name} is coming up.\n\n{next_call_sentence}\n\nMeet-up here:\n{meet_up_location}\n\n{crew_lead_section}\n\nCoordinator: {coordinator_name}\nEmanuel Labor Services\n\n★ IMPORTANT NOTES\n• Please do not be late. Give yourself plenty of time to find parking and walk to the meet-up location.\n• Please bring a screwdriver and crescent wrench.\n• Please text me here when you arrive at the meet-up location.\n\nPlease confirm.";

export function reconfirmSchedule(message: string) {
  const notice = "As the show approaches, I would like to reconfirm your schedule below. Please reply confirmed.";
  if (message.includes(notice)) return message;
  if (/^Schedule:/im.test(message)) return message.replace(/^Schedule:/im, `${notice}\n\nSchedule:`);
  return message.replace(/^([^\n]+)(?:\n|$)/, `$1\n\n${notice}\n`);
}
