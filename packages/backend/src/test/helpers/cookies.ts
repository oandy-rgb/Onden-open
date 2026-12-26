/** The cookies an answer sets, as the `cookie` header the browser would send back. */
export const cookiesOf = (res: Response): string => res.headers.getSetCookie().map((v) => v.split(";", 1)[0]).join("; ");
