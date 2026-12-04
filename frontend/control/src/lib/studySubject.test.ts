import { describe, expect, it } from "vitest";
import { subjectFromGoal } from "./studySubject";

describe("the subject a study goal names", () => {
  it("reads common phrasings", () => {
    expect(subjectFromGoal("i want to plan my Deep learning study for a week to complete the syllabus")).toBe("Deep learning");
    expect(subjectFromGoal("DL exam in 20 days")).toBe("DL");
    expect(subjectFromGoal("Help me study Operating Systems before the midterm")).toBe("Operating Systems");
    expect(subjectFromGoal("Revise DBMS for my exam next week")).toBe("DBMS");
    expect(subjectFromGoal("Exam on Computer Networks in 2 weeks")).toBe("Computer Networks");
  });

  it("returns nothing when no subject is named", () => {
    expect(subjectFromGoal("Exam in 20 days: plan everything")).toBe("");
    expect(subjectFromGoal("Plan my exam revision")).toBe("");
    expect(subjectFromGoal("Exam in 20 days: schedule, calendar, reminders and email my study partner.")).toBe("");
    expect(subjectFromGoal("Set up a study group and a study schedule")).toBe("");
    expect(subjectFromGoal("")).toBe("");
  });
});
