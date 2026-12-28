import { createContext, useContext } from "react";

/** The host module as an application hands it to a component: `useHost` answers what the page around it holds. */
export const HostContext = createContext<unknown>(undefined);
export const useHost = (): unknown => useContext(HostContext);
