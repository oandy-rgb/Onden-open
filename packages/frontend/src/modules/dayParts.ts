// What other modules borrow from the day views: 「安排時間」, which puts one task's times on a day's hours (the task
// sheet). Modules do not import each other, they meet in modules/*.ts. Kept out of modules/index, as taskParts is.
export { ArrangeTime } from "./daily";
