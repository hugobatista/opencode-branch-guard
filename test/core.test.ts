import { describe, expect, test } from "bun:test"
import {
  OPS,
  decide,
  decideAll,
  defaultSetting,
  gitOp,
  gitOps,
  resolveEffect,
  resolvePolicy,
  type Config,
  type ResolvedPolicy,
} from "../gui/lib/core"

describe("gitOp", () => {
  test("returns the mutation for a plain command", () => {
    expect(gitOp("git commit -m 'x'")).toBe("commit")
    expect(gitOp("git push origin main")).toBe("push")
  })

  test("returns null for non-git commands", () => {
    expect(gitOp("ls -la")).toBeNull()
    expect(gitOp("echo git commit")).toBeNull()
    expect(gitOp("")).toBeNull()
  })

  test("returns null for read-only commands", () => {
    expect(gitOp("git status")).toBeNull()
    expect(gitOp("git log --oneline")).toBeNull()
    expect(gitOp("git diff")).toBeNull()
  })

  test("skips global flags and their values", () => {
    expect(gitOp("git -C /tmp/repo commit -m x")).toBe("commit")
    expect(gitOp("git --git-dir=/tmp/repo/.git commit")).toBe("commit")
    expect(gitOp("git --git-dir /tmp/repo/.git commit")).toBe("commit")
    expect(gitOp("git -c core.hooksPath=/dev/null commit")).toBe("commit")
    expect(gitOp("git --no-pager commit")).toBe("commit")
  })

  test("returns null when git is invoked without a known mutation", () => {
    expect(gitOp("git")).toBeNull()
    expect(gitOp("git -C /tmp/repo")).toBeNull()
    expect(gitOp("git fetch")).toBeNull()
  })
})

describe("gitOps", () => {
  test("keeps mutations and drops read-only and non-git resources", () => {
    expect(gitOps(["git add .", "git status", "ls", "git commit -m x"])).toEqual([
      "add",
      "commit",
    ])
  })

  test("returns an empty list when nothing is a mutation", () => {
    expect(gitOps(["git status", "git log", "echo git commit"])).toEqual([])
  })
})

describe("defaultSetting", () => {
  test("distinguishes allow, ask, hard deny and unset", () => {
    const policy = { allow: ["commit"], ask: ["tag"], deny: ["reset"] }
    expect(defaultSetting(policy, "commit")).toBe("allow")
    expect(defaultSetting(policy, "tag")).toBe("ask")
    expect(defaultSetting(policy, "reset")).toBe("never")
    expect(defaultSetting(policy, "push")).toBe("unset")
  })
})

describe("resolvePolicy", () => {
  const config: Config = {
    default: { allow: ["commit", "push"], ask: ["tag"], deny: ["reset"] },
    branches: [{ matches: ["main"], overrides: { commit: "ask" } }],
    repos: {
      "/repo": { overrides: { commit: "allow", push: "deny" } },
    },
  }

  const effectOf = (policy: ResolvedPolicy, op: string) => {
    if (policy.allow.includes(op)) return "allow"
    if (policy.ask.includes(op)) return "ask"
    return "deny"
  }

  test("uses the default when no rule matches", () => {
    const policy = resolvePolicy(config, "feature", "/other")
    expect(effectOf(policy, "commit")).toBe("allow")
    expect(effectOf(policy, "push")).toBe("allow")
    expect(effectOf(policy, "tag")).toBe("ask")
    expect(effectOf(policy, "reset")).toBe("deny")
    expect(effectOf(policy, "merge")).toBe("deny")
  })

  test("a branch rule overrides only the operations it lists", () => {
    const policy = resolvePolicy(config, "main", "/other")
    expect(effectOf(policy, "commit")).toBe("ask")
    // Not listed by the branch rule, so it inherits the default.
    expect(effectOf(policy, "push")).toBe("allow")
    expect(effectOf(policy, "tag")).toBe("ask")
  })

  test("a repository rule layers over the branch rule", () => {
    const policy = resolvePolicy(config, "main", "/repo")
    expect(effectOf(policy, "commit")).toBe("allow")
    expect(effectOf(policy, "push")).toBe("deny")
    // Not listed by the repository rule; the branch does not list it either,
    // so it inherits the default.
    expect(effectOf(policy, "tag")).toBe("ask")
  })

  test("a branch rule can list several branches", () => {
    const multi: Config = {
      default: { allow: ["commit"] },
      branches: [{ matches: ["main", "master"], overrides: { commit: "ask" } }],
    }
    expect(effectOf(resolvePolicy(multi, "main", undefined), "commit")).toBe("ask")
    expect(effectOf(resolvePolicy(multi, "master", undefined), "commit")).toBe("ask")
    expect(effectOf(resolvePolicy(multi, "feature", undefined), "commit")).toBe("allow")
  })

  test("later branch rules override earlier ones per operation", () => {
    const layered: Config = {
      default: { allow: ["commit", "push", "merge"] },
      branches: [
        { matches: ["main", "release"], overrides: { commit: "ask", push: "ask", merge: "ask" } },
        { matches: ["release"], overrides: { push: "allow" } },
      ],
    }
    const release = resolvePolicy(layered, "release", undefined)
    expect(effectOf(release, "commit")).toBe("ask")
    expect(effectOf(release, "push")).toBe("allow")
    expect(effectOf(release, "merge")).toBe("ask")

    const main = resolvePolicy(layered, "main", undefined)
    expect(effectOf(main, "push")).toBe("ask")
  })

  test("reversing branch rules changes the winner", () => {
    const reversed: Config = {
      default: { allow: ["push"] },
      branches: [
        { matches: ["release"], overrides: { push: "allow" } },
        { matches: ["main", "release"], overrides: { push: "ask" } },
      ],
    }
    expect(effectOf(resolvePolicy(reversed, "release", undefined), "push")).toBe("ask")
  })

  test("a repository override can override a branch override", () => {
    const layered: Config = {
      default: { allow: ["push"] },
      branches: [{ matches: ["main"], overrides: { push: "deny" } }],
      repos: { "/repo": { overrides: { push: "allow" } } },
    }
    expect(resolvePolicy(layered, "main", "/repo").allow).toContain("push")
  })

  test("a default hard deny cannot be overridden", () => {
    const hard: Config = {
      default: { deny: ["reset"] },
      branches: [{ matches: ["main"], overrides: { reset: "allow" } }],
      repos: { "/repo": { overrides: { reset: "allow" } } },
    }
    expect(resolvePolicy(hard, "main", "/repo").deny).toContain("reset")
  })

  test("fail-closed when no config is present", () => {
    const policy = resolvePolicy({}, "main", "/repo")
    expect(policy.allow).toEqual([])
    expect(policy.ask).toEqual([])
    for (const op of OPS) expect(decide(op, policy).effect).toBe("deny")
  })
})

describe("resolveEffect", () => {
  const config: Config = {
    default: { allow: ["commit"], ask: ["tag"], deny: ["reset"] },
    branches: [{ matches: ["main"], overrides: { commit: "ask" } }],
    repos: { "/repo": { overrides: { commit: "deny" } } },
  }

  test("reports the layer that decided", () => {
    expect(resolveEffect(config, "feature", undefined, "commit")).toEqual({
      effect: "allow",
      source: "default",
      hardDeny: false,
      matched: undefined,
    })
    expect(resolveEffect(config, "main", undefined, "commit")).toEqual({
      effect: "ask",
      source: "branch",
      hardDeny: false,
      matched: "main",
    })
    expect(resolveEffect(config, "main", "/repo", "commit")).toEqual({
      effect: "deny",
      source: "repository",
      hardDeny: false,
      matched: "/repo",
    })
  })

  test("marks a default deny as a hard deny", () => {
    expect(resolveEffect(config, "main", "/repo", "reset")).toEqual({
      effect: "deny",
      source: "default",
      hardDeny: true,
      matched: undefined,
    })
  })

  test("an unset operation resolves to deny from the default", () => {
    expect(resolveEffect(config, undefined, undefined, "push")).toEqual({
      effect: "deny",
      source: "default",
      hardDeny: false,
      matched: undefined,
    })
  })
})

describe("decide", () => {
  test("allows an operation in allow and not in deny or ask", () => {
    expect(decide("commit", { allow: ["commit"], ask: [], deny: [] }).effect).toBe("allow")
  })

  test("asks for an operation in ask", () => {
    const decision = decide("commit", { allow: [], ask: ["commit"], deny: [] })
    expect(decision.effect).toBe("ask")
    expect(decision.message).toContain("commit")
  })

  test("deny wins over ask and allow", () => {
    const decision = decide("push", { allow: ["push"], ask: ["push"], deny: ["push"] })
    expect(decision.effect).toBe("deny")
    expect(decision.message).toContain("denied")
  })

  test("ask wins over allow", () => {
    expect(decide("commit", { allow: ["commit"], ask: ["commit"], deny: [] }).effect).toBe("ask")
  })

  test("denies an operation missing from every list", () => {
    const decision = decide("commit", { allow: [], ask: [], deny: [] })
    expect(decision.effect).toBe("deny")
    expect(decision.message).toContain("not allowed")
  })
})

describe("decideAll", () => {
  const allowAll = { allow: ["add", "commit", "push"], ask: [], deny: [] }

  test("allows when every operation is allowed", () => {
    const decision = decideAll(["add", "commit"], allowAll)
    expect(decision.effect).toBe("allow")
    expect(decision.decisions).toEqual(["add:allow", "commit:allow"])
  })

  test("an ask escalates a compound command", () => {
    const decision = decideAll(["add", "commit"], { allow: ["add"], ask: ["commit"], deny: [] })
    expect(decision.effect).toBe("ask")
    expect(decision.message).toContain("commit")
    expect(decision.decisions).toEqual(["add:allow", "commit:ask"])
  })

  test("a deny wins and stops the scan", () => {
    const decision = decideAll(
      ["add", "push", "commit"],
      { allow: ["add"], ask: ["commit"], deny: ["push"] },
    )
    expect(decision.effect).toBe("deny")
    expect(decision.message).toContain("push")
    expect(decision.decisions).toEqual(["add:allow", "push:deny"])
  })

  test("an empty command allows and records nothing", () => {
    expect(decideAll([], allowAll)).toEqual({ effect: "allow", message: undefined, decisions: [] })
  })
})
