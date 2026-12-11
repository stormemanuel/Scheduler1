import type { AssignmentRecord, SubCallRecord } from "./events-types";

export function crewAreaSwapRows(first: AssignmentRecord, second: AssignmentRecord, firstCall: SubCallRecord, secondCall: SubCallRecord) {
  if (first.id === second.id || first.crew_id === second.crew_id) throw new Error("Select two different crew members.");
  if (firstCall.id === secondCall.id) throw new Error("Choose crew from different sub-calls.");
  if (firstCall.labor_day_id !== secondCall.labor_day_id) throw new Error("Crew can only be swapped on the same labor day.");
  const active = (row: AssignmentRecord) => !/^(?:cancelled|canceled|removed|declined|unavailable|no_show_replaced|called_in_replacement_used)$/i.test(row.status);
  if (!active(first) || !active(second)) throw new Error("Only active scheduled crew can be swapped.");
  const move = (person: AssignmentRecord, source: SubCallRecord, destination: SubCallRecord, destinationOrder: number) => ({
    ...person,
    sub_call_id: destination.id,
    sort_order: destinationOrder,
    // Materialize effective times even when the source had no explicit override.
    // Otherwise the destination call's defaults would silently change the shift.
    start_time: person.start_time || source.start_time,
    end_time: person.end_time || source.end_time,
    day_type: person.day_type || source.day_type || null,
  });
  return [move(first, firstCall, secondCall, second.sort_order), move(second, secondCall, firstCall, first.sort_order)];
}
