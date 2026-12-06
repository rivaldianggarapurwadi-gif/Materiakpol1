import { createReadStream, createWriteStream } from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, S3Client, paginateListObjectsV2,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

const { MEDIA_S3_ENDPOINT, MEDIA_S3_BUCKET, MEDIA_S3_REGION,
  MEDIA_S3_ACCESS_KEY_ID, MEDIA_S3_SECRET_ACCESS_KEY } = process.env;
const settings = [MEDIA_S3_ENDPOINT, MEDIA_S3_BUCKET, MEDIA_S3_REGION,
  MEDIA_S3_ACCESS_KEY_ID, MEDIA_S3_SECRET_ACCESS_KEY];

if (settings.some(Boolean) && !settings.every(Boolean)) {
  throw new Error('Configure all five MEDIA_S3 variables for bucket storage');
}

export const bucketEnabled = settings.every(Boolean);
const client = bucketEnabled ? new S3Client({
  endpoint: MEDIA_S3_ENDPOINT,
  region: MEDIA_S3_REGION,
  forcePathStyle: process.env.MEDIA_S3_PATH_STYLE === '1',
  credentials: { accessKeyId: MEDIA_S3_ACCESS_KEY_ID, secretAccessKey: MEDIA_S3_SECRET_ACCESS_KEY },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
}) : null;

export const databaseObject = 'restore/akpol.sqlite';

export function readObject(key, options = {}, head = false) {
  const Command = head ? HeadObjectCommand : GetObjectCommand;
  return client.send(new Command({ Bucket: MEDIA_S3_BUCKET, Key: key, ...options }));
}

export async function objectSize(key) {
  try { return (await readObject(key, {}, true)).ContentLength; }
  catch (error) {
    if (error.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

export async function downloadObject(key, destination) {
  const object = await readObject(key);
  await pipeline(object.Body, createWriteStream(destination, { mode: 0o600 }));
}

export async function uploadObject(key, source) {
  const { size } = await fsp.stat(source);
  await putObject(key, createReadStream(source), size);
}

async function putObject(key, body, size) {
  await new Upload({
    client,
    params: { Bucket: MEDIA_S3_BUCKET, Key: key, Body: body, ContentLength: size },
    queueSize: 2,
    partSize: 16 * 1024 * 1024,
  }).done();
}

export async function uploadDirectory(directory, prefix) {
  for (const entry of await fsp.readdir(directory, { withFileTypes: true })) {
    const source = path.join(directory, entry.name);
    const key = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await uploadDirectory(source, key);
    else if (entry.isFile()) await uploadObject(key, source);
  }
}

export function deleteObject(key) {
  return client.send(new DeleteObjectCommand({ Bucket: MEDIA_S3_BUCKET, Key: key }));
}

export async function* objectKeys(prefix) {
  for await (const page of paginateListObjectsV2({ client }, { Bucket: MEDIA_S3_BUCKET, Prefix: prefix })) {
    for (const object of page.Contents || []) yield object.Key;
  }
}

export async function deletePrefix(prefix) {
  for await (const key of objectKeys(prefix)) await deleteObject(key);
}

export async function trashOriginal(key, id) {
  if (await objectSize(key) === null) return;
  await copyObject(key, `trash/${Date.now()}-${id}/${path.posix.basename(key)}`);
  await deleteObject(key);
}

export async function copyObject(key, destination) {
  const object = await readObject(key);
  await putObject(destination, object.Body, object.ContentLength);
}
