// biome-ignore format: a word list
const FIRST = [
  "amber", "bold", "brave", "bright", "calm", "clear", "clever", "cosmic", "crisp", "daring",
  "eager", "early", "fresh", "gentle", "golden", "happy", "keen", "lively", "lucky", "mellow",
  "misty", "nimble", "noble", "polar", "quiet", "rapid", "silver", "sunny", "swift", "warm",
]
// biome-ignore format: a word list
const SECOND = [
  "atlas", "badger", "bay", "beacon", "birch", "canyon", "cedar", "comet", "coral", "delta",
  "falcon", "fjord", "forest", "garden", "harbor", "island", "lagoon", "lantern", "maple", "meadow",
  "meteor", "orbit", "otter", "pine", "river", "robin", "summit", "valley", "willow", "workshop",
]

const pick = (words: string[]) => words[Math.floor(Math.random() * words.length)] ?? "box"

/** A friendly name for a new box, for example "quiet-harbor". */
export const randomBoxName = () => `${pick(FIRST)}-${pick(SECOND)}`
