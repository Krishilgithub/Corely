/** What each action outputs, for `{{ steps.<key>.<field> }}`: the builder's hint and the sentence composer's prompt. */
export const STEP_OUTPUTS: Record<string, string[]> = {
  "corely.ask": ["answer", "sources"],
  "corely.summarize": ["summary", "documentCount", "documents"],
  "corely.create_memory": ["memoryId", "title"],
  "corely.notify": ["notificationId"],
  "corely.start_workflow": ["runId"],
  condition: ["result"],
  "slack.post_message": ["ts", "channel"],
  "linear.create_issue": ["identifier", "url", "issueId"],
  "linear.add_comment": ["url", "issue"],
  "email.send": ["delivered", "recipients"],
  "http.request": ["status", "json", "body"],
};
