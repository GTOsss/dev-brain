import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ProjectFilesService } from '../src/projects/project-files.service';
import type { ProjectsService } from '../src/projects/projects.service';

function createFilesService(root: string): ProjectFilesService {
  const projects = {
    findOne: async () => ({ id: 'project-1', path: root }),
  } as unknown as ProjectsService;
  return new ProjectFilesService(projects);
}

test('spec-create: file-operation создаёт директорию и файл .spec/ без существующей .spec', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-spec-create-'));
  try {
    const service = createFilesService(root);

    // Отсутствующую .spec/ создаём директорией раздела (рекурсивный mkdir на сервере).
    const directory = await service.fileOperation(
      'owner-1',
      'project-1',
      'create-directory',
      '.spec/10-новый-раздел',
    );
    assert.equal(directory.ok, true);
    assert.equal(directory.path, '.spec/10-новый-раздел');

    const created = await service.fileOperation(
      'owner-1',
      'project-1',
      'create',
      '.spec/10-новый-раздел/10-1-новый-файл.md',
      { content: '# Новый файл\n\nОписание.\n' },
    );
    assert.equal(created.ok, true);
    assert.equal(created.path, '.spec/10-новый-раздел/10-1-новый-файл.md');

    const tree = await service.listSpecTree('owner-1', 'project-1');
    assert.equal(tree.sections.length, 1);
    assert.equal(tree.sections[0].name, '10-новый-раздел');
    assert.equal(tree.sections[0].files.length, 1);
    assert.equal(tree.sections[0].files[0].relativePath, '10-новый-раздел/10-1-новый-файл.md');
    assert.equal(tree.sections[0].files[0].title, 'Новый файл');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('spec-create: создание файла в новом разделе рекурсивно создаёт .spec/ и раздел', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-brain-spec-create-'));
  try {
    const service = createFilesService(root);

    const created = await service.fileOperation(
      'owner-1',
      'project-1',
      'create',
      '.spec/11-раздел/11-1-файл.md',
    );
    assert.equal(created.ok, true);

    const tree = await service.listSpecTree('owner-1', 'project-1');
    assert.deepEqual(
      tree.sections.map((section) => [section.name, section.files.map((file) => file.relativePath)]),
      [['11-раздел', ['11-раздел/11-1-файл.md']]],
    );

    // Повторное создание существующего файла — 409 FILE_EXISTS, без перезаписи.
    await assert.rejects(
      () =>
        service.fileOperation('owner-1', 'project-1', 'create', '.spec/11-раздел/11-1-файл.md', {
          content: 'другой текст',
        }),
      /Файл уже существует/,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
