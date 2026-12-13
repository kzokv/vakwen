import { z } from "zod";

const isoDate = z.regexes.date.source.slice(1, -1);
const timeWithOffset = String.raw`(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})`;

// Keep minute precision, arbitrary fractional seconds and compact offsets accepted by the API.
export const isoDateTimeSchema = z.string().regex(new RegExp(`^${isoDate}T${timeWithOffset}$`), "Invalid datetime");
