// Import first in a test file that runs the backend as the browser app does: the request context is the serial stack
// (requestContext.ts createSerialContextProvider, browser/hostSetup.ts). Nothing may overlap, so send requests through a queue.
import { createSerialContextProvider, useContextProvider } from "../../requestContext.js";

useContextProvider(createSerialContextProvider());
