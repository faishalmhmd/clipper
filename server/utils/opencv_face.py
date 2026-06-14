import cv2
import sys
import json

def detect_face(image_path):
    # Read the image
    img = cv2.imread(image_path)
    if img is None:
        print(json.dumps({"error": "Could not read image"}))
        return

    # Convert to grayscale
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

    # Load Haar cascade
    face_cascade = cv2.CascadeClassifier(cv2.data.haarcascades + 'haarcascade_frontalface_default.xml')

    # Detect faces
    faces = face_cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(30, 30))

    if len(faces) == 0:
        print(json.dumps({"error": "No face found"}))
        return

    # Find the largest face
    best_face = faces[0]
    for face in faces:
        if face[2] * face[3] > best_face[2] * best_face[3]:
            best_face = face

    # Calculate normalized center
    x, y, w, h = best_face
    height, width, _ = img.shape
    
    center_x = (x + w / 2.0) / width
    center_y = (y + h / 2.0) / height

    print(json.dumps({"x": center_x, "y": center_y}))

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(json.dumps({"error": "No image path provided"}))
        sys.exit(1)
    
    detect_face(sys.argv[1])
