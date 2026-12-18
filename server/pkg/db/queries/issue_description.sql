
-- name: InsertIssueDescriptionRevision :exec
INSERT INTO issue_description_revision (issue_id, workspace_id, revision, content)
VALUES (@issue_id, @workspace_id, @revision, @content)
ON CONFLICT (issue_id, revision) DO UPDATE SET content = EXCLUDED.content;

-- name: PruneIssueDescriptionRevisions :exec
DELETE FROM issue_description_revision
WHERE issue_id = @issue_id AND revision < @keep_from;
