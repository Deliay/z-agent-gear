/** Needs You 稳定键（NeedsYouItem.key / Web Push needsYouKey 单一来源）。 */
export function permissionKey(interactionId: string): string {
  return `permission:${interactionId}`;
}

export function elicitationKey(interactionId: string): string {
  return `elicitation:${interactionId}`;
}

export function reviewKey(reviewId: string): string {
  return `review:${reviewId}`;
}

export function workflowHumanNodeKey(instanceId: string, nodeId: string): string {
  return `workflow:${instanceId}:${nodeId}`;
}

export function workgroupStalledKey(workgroupId: string, memberSlug: string): string {
  return `workgroup:${workgroupId}:${memberSlug}`;
}
