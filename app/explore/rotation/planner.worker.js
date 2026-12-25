import { runComparison } from "../../../lib/rotation/run.js";

self.onmessage = ({ data }) => {
  try { self.postMessage(runComparison(data)); }
  catch (error) { self.postMessage({ error: error.message }); }
};
