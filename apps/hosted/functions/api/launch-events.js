import { handleEvents } from "../../src/events.mjs";
export const onRequest = ({request,env}) => handleEvents(request,env);
