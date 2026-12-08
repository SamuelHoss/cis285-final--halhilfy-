
# Feature Plan: Close/Reopen Group

## 1. Feature Overview

Add the ability for a group to be closed and reopened. When a group is closed, users can still view its information and existing expenses, but cannot create, edit, or delete expenses.

A group owner or authorized user can reopen the group to restore normal expense operations.

## 2. Goals

- Provide a Close Group and Reopen Group action.
- Display a visible Closed status when the group is closed.
- Prevent expense creation, modification, and deletion while closed.
- Preserve existing group information and expenses.
- Allow groups to be reopened without losing data.

## 3. Database Changes

- Add an `isClosed` Boolean field to the Prisma Group model.
- Default the field to `false`.
- Create a Prisma migration to add the field.
- Ensure existing groups remain open after migration.

## 4. Backend Changes

- Add a dedicated tRPC mutation for closing and reopening a group.
- Register the mutation in the groups router.
- Validate the group identifier and requested state.
- Update the Group record through Prisma.
- Reject expense creation when the group is closed.
- Reject expense updates when the group is closed.
- Reject expense deletion when the group is closed.
- Enforce restrictions server-side rather than relying only on UI controls.

## 5. Frontend Changes

- Add a Close Group/Reopen Group control.
- Display a Closed banner or status indicator.
- Disable or hide expense creation, editing, and deletion controls while closed.
- Update the interface after a successful close or reopen operation.
- Continue allowing users to view group details and existing expenses.

## 6. Testing Strategy

- Verify a group can be closed.
- Verify a closed group can be reopened.
- Verify closing an already closed group behaves safely.
- Verify reopening an already open group behaves safely.
- Verify expense creation is rejected for closed groups.
- Verify expense updates are rejected for closed groups.
- Verify expense deletion is rejected for closed groups.
- Verify normal expense operations work when a group is open.
- Run Jest tests.
- Run TypeScript checks.

## 7. Validation Commands

```bash
npm test
npm run check-types
```

## 8. Seed Data

- Add an idempotent `seed:demo` script.
- Create a demonstration group with the ID `final-demo`.
- Ensure repeated seed executions do not create duplicate demo groups.

## 9. Documentation

- Document the feature in the README.
- Include the feature behavior and how to run the tests.
- Record AI assistance and implementation prompts in `AI_LOG.md`.

## 10. Implementation Sequence

1. Update the Prisma Group model.
2. Create and apply the migration.
3. Implement the close/reopen backend mutation.
4. Register the mutation in the groups router.
5. Enforce closed-group restrictions in expense operations.
6. Implement the frontend control and Closed status.
7. Add unit tests.
8. Implement the idempotent demo seed.
9. Update README and AI_LOG.
10. Run tests and type checking.
11. Commit changes and open a pull request.
12. Merge the feature branch.
13. Verify the project in a fresh Codespace.
14. Record the final demonstration video.
