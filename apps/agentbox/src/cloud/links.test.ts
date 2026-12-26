import { expect, test } from "bun:test"
import { cloudLinks } from "./links"

test("the links name the box, so the dashboard shows the right team", () => {
  expect(cloudLinks({ controlPlane: "https://app.example.com", boxId: "box_1" })).toEqual({
    dashboard: "https://app.example.com/from-box?box=box_1&to=boxes",
    billing: "https://app.example.com/from-box?box=box_1&to=billing",
    newBox: "https://app.example.com/from-box?box=box_1&to=new",
  })
})
