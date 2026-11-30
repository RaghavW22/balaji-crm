/**
 * Direct browser-to-Cloudinary unsigned image upload utility.
 * Reads config from localStorage (synced via Firestore shared settings) or Vite env vars.
 */

export const DEFAULT_CLOUDINARY_CLOUD_NAME = 'te8hnyaj';
export const DEFAULT_CLOUDINARY_UPLOAD_PRESET = 'balaji_products';

export const getCloudinaryConfig = () => {
  const cloudName = (
    localStorage.getItem('cloudinary_cloud_name') ||
    import.meta.env.VITE_CLOUDINARY_CLOUD_NAME ||
    DEFAULT_CLOUDINARY_CLOUD_NAME
  ).trim();

  const uploadPreset = (
    localStorage.getItem('cloudinary_upload_preset') ||
    import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET ||
    DEFAULT_CLOUDINARY_UPLOAD_PRESET
  ).trim();

  return { cloudName, uploadPreset };
};

export const saveCloudinaryConfigLocally = (cloudName, uploadPreset) => {
  localStorage.setItem('cloudinary_cloud_name', (cloudName || '').trim());
  localStorage.setItem('cloudinary_upload_preset', (uploadPreset || '').trim());
};

export const uploadImageToCloudinary = async (file, overrideConfig = {}) => {
  if (!file) {
    throw new Error('No image file selected.');
  }
  if (!file.type.startsWith('image/')) {
    throw new Error(`"${file.name}" is not a valid image file.`);
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error(`"${file.name}" exceeds 10 MB. Please choose a smaller image.`);
  }

  const stored = getCloudinaryConfig();
  const cloudName = (overrideConfig.cloudName || stored.cloudName || '').trim();
  const uploadPreset = (overrideConfig.uploadPreset || stored.uploadPreset || '').trim();

  if (!cloudName || !uploadPreset) {
    throw new Error('Cloudinary Cloud Name and Unsigned Upload Preset are required before uploading.');
  }

  const formData = new FormData();
  formData.append('file', file);
  formData.append('upload_preset', uploadPreset);
  formData.append('folder', 'balaji-crm-products');

  const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
    method: 'POST',
    body: formData
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.secure_url) {
    throw new Error(data?.error?.message || `Cloudinary upload failed (HTTP ${response.status}).`);
  }

  return data.secure_url;
};
