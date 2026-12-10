package com.example.workspace.document;

/** Port to the document service, which owns the documents of every workspace. */
public interface DocumentClient {
    /** Deletes every document of the workspace, acting as the given user (who must own it). */
    void deleteAllIn(Long workspaceId, String actingUserId);
}
