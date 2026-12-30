/**
 * Reading episodes takes most of what Gemini gives for free, so only the owner's own copy of the app
 * does it (`npm run dev`, or `npm run add-series` for a whole season). On the live site everybody
 * watches series that are finished, and Gemini only checks their answers.
 */
export const CAN_READ = Boolean(import.meta.env?.DEV || import.meta.env?.VITE_CAN_READ);
